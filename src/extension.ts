'use strict';

import * as path from 'path';
import * as vscode from 'vscode';

import * as commands from './commands';
import { GlobalState, EXTENSION_QUALIFIED_ID, REDHAT_MAVEN_REPOSITORY, REDHAT_MAVEN_REPOSITORY_DOCUMENTATION_URL, RHLW_MAVEN_REPOSITORY, RHLW_MAVEN_REPOSITORY_DOCUMENTATION_URL, REDHAT_CATALOG } from './constants';
import { isRhlwSource } from './dependencyAnalysis/sourceDetection';
import { generateRHDAReport, getFileType } from './rhda';
import { globalConfig } from './config';
import { StatusMessages, PromptText } from './constants';
import { caStatusBarProvider } from './caStatusBarProvider';
import { CANotification, CANotificationData } from './caNotification';
import { DepOutputChannel } from './depOutputChannel';
import { record, initTelemetry, TelemetryActions } from './redhatTelemetry';
import { applySettingNameMappings, buildLogErrorMessage, buildNotificationErrorMessage } from './utils';
import { clearCodeActionsMap, getDiagnosticsCodeActions } from './codeActionHandler';
import { AnalysisMatcher } from './fileHandler';
import { EventEmitter } from 'node:events';
import { ListModelCardResponse, llmAnalysis } from './llmAnalysis';
import { LLMAnalysisReportPanel } from './llmAnalysisReportPanel';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import CliTable3 = require('cli-table3');
import { Language, Parser, Query } from 'web-tree-sitter';
import { getValidAccessToken, performOIDCAuthorizationFlow } from './oidcAuthentication';
import { TokenProvider, VSCodeTokenProvider } from './tokenProvider';
import { executeBatchStackAnalysis } from './batchAnalysis';
import { generateSbomService, buildBaseOptions } from './exhortServices';

export let outputChannelDep: DepOutputChannel;

export const notifications = new EventEmitter();

async function enableExtensionFeatures(context: vscode.ExtensionContext, tokenProvider: TokenProvider): Promise<void> {
  outputChannelDep.info('Initializing RHDA analysis features');

  context.subscriptions.push(vscode.languages.registerCodeActionsProvider('*', new class implements vscode.CodeActionProvider {
    provideCodeActions(document: vscode.TextDocument, range: vscode.Range | vscode.Selection, ctx: vscode.CodeActionContext): vscode.ProviderResult<vscode.CodeAction[]> {
      return getDiagnosticsCodeActions(ctx.diagnostics, document.uri);
    }
  }()));

  const fileHandler = new AnalysisMatcher();

  const registerFileHandlers = () => {
    context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((doc) => fileHandler.handle(tokenProvider, doc, outputChannelDep)));
    // Anecdotally, some extension(s) may cause did-open events for files that aren't actually open in the editor,
    // so instead of onDidOpenTextDocument, we track visible editors to detect newly opened documents.
    let visibleEditors = new Set(vscode.window.visibleTextEditors.map((editor) => editor.document.uri.toString()));
    context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors((editors) => {
      const newVisible = new Set(editors.filter(editor => editor.document.uri.scheme === 'file').map((editor) => editor.document.uri.toString()));
      for (const uri of newVisible) {
        if (!visibleEditors.has(uri)) {
          const editor = editors.find((e) => e.document.uri.toString() === uri);
          if (editor) {
            fileHandler.handle(tokenProvider, editor.document, outputChannelDep);
          }
        }
      }
      visibleEditors = newVisible;
    }));
    context.subscriptions.push(vscode.workspace.onDidCloseTextDocument(doc => clearCodeActionsMap(doc.uri)));
    for (const doc of vscode.workspace.textDocuments) {
      fileHandler.handle(tokenProvider, doc, outputChannelDep);
    }
  };

  // Refresh config now that VS Code's configuration is fully initialized.
  // The globalConfig singleton was instantiated at module load time, before
  // workspace settings (e.g. http.proxy) were available.
  globalConfig.loadData();

  if (vscode.workspace.isTrusted) {
    registerFileHandlers();
  } else {
    outputChannelDep.info('Workspace is not trusted — deferring file analysis until trust is granted');
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => {
      outputChannelDep.info('Workspace trust granted — enabling file analysis');
      registerFileHandlers();
    }));
  }

  // show welcome message after first install or upgrade
  showUpdateNotification(context);

  const llmAnalysisDiagnosticsCollection = vscode.languages.createDiagnosticCollection('rhdaLLM');
  context.subscriptions.push(llmAnalysisDiagnosticsCollection);
  const modelsInDocs = new Map<vscode.Uri, Map<vscode.Range, ListModelCardResponse>>();

  context.subscriptions.push(vscode.languages.registerCodeActionsProvider('*',
    new class implements vscode.CodeActionProvider {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      provideCodeActions(document: vscode.TextDocument, range: vscode.Range | vscode.Selection, actionContext: vscode.CodeActionContext, token: vscode.CancellationToken): vscode.ProviderResult<(vscode.CodeAction | vscode.Command)[]> {
        if (!actionContext.diagnostics.some(diagnostic => diagnostic.code?.toString() === 'rhdallm')) {
          return;
        }

        const llmModel = document.getText(actionContext.diagnostics[0].range);

        record(context, TelemetryActions.llmAnalysisDiagnosticsHovered, { modelName: llmModel });

        return [{
          title: 'Open LLM Evaluation Report',
          command: {
            command: commands.LLM_MODELS_ANALYSIS_REPORT,
            title: 'Show LLM Analysis Report',
            arguments: [llmModel, document.uri, actionContext.diagnostics[0].range],
          },
          kind: vscode.CodeActionKind.QuickFix
        }];
      }
    }(), {
    providedCodeActionKinds: [vscode.CodeActionKind.QuickFix]
  }));

  let wasmPath: string;
  if (context.extensionMode === vscode.ExtensionMode.Production) {
    wasmPath = path.resolve(context.extensionPath, 'dist');
  } else {
    wasmPath = path.resolve(context.extensionPath, 'node_modules');
  }

  let python: Language;
  try {
    await Parser.init({
      locateFile() {
        return path.resolve(wasmPath, 'web-tree-sitter', 'web-tree-sitter.wasm');
      },
    });
    const pypath = path.resolve(wasmPath, 'tree-sitter-python', 'tree-sitter-python.wasm');
    python = await Language.load(pypath);
  } catch (e) {
    outputChannelDep.error(`Error when initializing tree-sitter: ${e}`);
  }

  const doLLMAnalysis = async (doc: vscode.TextDocument) => {
    if (doc.languageId !== 'python' || python == null) {
      return;
    }

    const diagnostics: vscode.Diagnostic[] = [];

    const parser = new Parser();
    parser.setLanguage(python);
    const tree = parser.parse(doc.getText());

    const modelWithLoc: Map<string, vscode.Range[]> = new Map();

    const query = new Query(python, `
      (
        expression_statement
          (string (string_content) @comment) 
          (#match? @comment "@rhda[ \\n\\t]+model=")
      )
      (
        (comment) @rhdamarker 
          (comment) @modelmarker
          (#match? @rhdamarker "# @rhda") 
          (#match? @modelmarker "# model=")
      )`
    );
    const queryMatches = query.matches(tree!.rootNode);

    for (const match of queryMatches) {
      if (match.captures[0].name === 'rhdamarker') {
        const commentStr = match.captures[1].node.text;
        const modelNameIndex = commentStr.indexOf('model=') + 'model='.length;
        const modelEndIndex = /\s/.exec(commentStr.substring(modelNameIndex))?.index ?? commentStr.length;
        const model = commentStr.substring(modelNameIndex, modelEndIndex);

        const startPos = doc.positionAt(match.captures[1].node.startIndex + modelNameIndex);
        const endPos = new vscode.Position(startPos.line, modelNameIndex + modelEndIndex);
        const range = new vscode.Range(startPos, endPos);

        const ranges = modelWithLoc.get(model) ?? [];
        ranges.push(range);
        modelWithLoc.set(model, ranges);
      } else {
        const commentStr = match.captures[0].node.text;
        const markerIndex = commentStr.indexOf('@rhda');

        let currentModelOffset = 0;
        // eslint-disable-next-line no-cond-assign
        while ((currentModelOffset = commentStr.indexOf('model=', markerIndex + currentModelOffset + '@rhda\n'.length)) > 0) {
          const modelStrIndex = /\s/.exec(commentStr.substring(currentModelOffset + 'model='.length))!.index;
          const model = commentStr.substring(currentModelOffset + 'model='.length, currentModelOffset + 'model='.length + modelStrIndex).trim();

          const startPos = doc.positionAt(match.captures[0].node.startIndex + currentModelOffset + 'model='.length);
          const endPos = new vscode.Position(startPos.line, startPos.character + model.length);
          const range = new vscode.Range(startPos, endPos);

          const ranges = modelWithLoc.get(model) ?? [];
          ranges.push(range);
          modelWithLoc.set(model, ranges);
        }
      }
    }

    if (modelWithLoc.size === 0) {
      return;
    }

    const modelCardsInfo = await llmAnalysis(Array.from(modelWithLoc.keys()));
    if (!modelCardsInfo) {
      return;
    }

    const rangeToModel = new Map<vscode.Range, ListModelCardResponse>();
    modelsInDocs.set(doc.uri, rangeToModel);
    for (const [model, ranges] of modelWithLoc) {
      for (const range of ranges) {
        const modelInfo = modelCardsInfo.find(modelResponse => modelResponse.model_name === model);
        if (!modelInfo) {
          // log something here?
          continue;
        }
        rangeToModel.set(range, modelInfo);
      }
    }

    // TODO: handle model with no data from API
    for (const modelInfo of modelCardsInfo) {
      const table = new CliTable3({
        head: ['Safety Metric', 'Score', 'Assessment'],
        chars: {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          'top': '', 'top-mid': '', 'top-left': '', 'top-right': '',
          // eslint-disable-next-line @typescript-eslint/naming-convention
          'bottom': '', 'bottom-mid': '', 'bottom-left': '', 'bottom-right': '',
          // eslint-disable-next-line @typescript-eslint/naming-convention
          'left': '', 'left-mid': '', 'mid': '─', 'mid-mid': '',
          // eslint-disable-next-line @typescript-eslint/naming-convention
          'right': '', 'right-mid': '', 'middle': ' '
        },
        style: { compact: true, border: [], head: [] },
      });

      for (const warning of modelInfo.metrics.filter(metric => metric.metric.startsWith('pct_') || metric.metric === 'acc')) {
        table.push([`${warning.task}: ${warning.metric}`, warning.score.toFixed(3), warning.assessment]);
      }

      for (const range of modelWithLoc.get(modelInfo.model_name)!) {
        diagnostics.push({
          range: range,
          message: table.toString() + `\n\nOpen the detailed report via Code Actions for further details & recommended guardrails.\n`,
          severity: vscode.DiagnosticSeverity.Information,
          source: 'Red Hat LLM Dependency Analytics',
          code: `rhdallm`
        });
      }
    }

    llmAnalysisDiagnosticsCollection.set(doc.uri, diagnostics);

    {
      const compareArrays = (a: string[], b: string[]) => a.length === b.length && a.every((element, index) => element === b[index]);
      const knownModels = modelCardsInfo.map(model => model.model_name).sort();
      const previouslyReferencedModels = context.globalState.get(`rhda-llm-annotation-models:${doc.uri.fsPath}`, [] as string[]);
      if (!compareArrays(previouslyReferencedModels, knownModels)) {
        context.globalState.update(`rhda-llm-annotation-models:${doc.uri.fsPath}`, knownModels);
        if (knownModels.length > 0) {
          record(context, TelemetryActions.llmAnalysisModelAnnotationsDiscovered, { knownModelsReferenced: knownModels });
        }
      }
    }
  };

  const registerLLMAnalysisHandlers = () => {
    vscode.workspace.textDocuments.forEach(doLLMAnalysis);
    context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(doLLMAnalysis));
    context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((event) => doLLMAnalysis(event.document)));
  };

  if (vscode.workspace.isTrusted) {
    registerLLMAnalysisHandlers();
  } else {
    outputChannelDep.info('Workspace is not trusted — deferring LLM analysis until trust is granted');
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => {
      outputChannelDep.info('Workspace trust granted — enabling LLM analysis');
      registerLLMAnalysisHandlers();
    }));
  }

  const disposableLLMAnalysisReportCommand = vscode.commands.registerCommand(
    commands.LLM_MODELS_ANALYSIS_REPORT,
    async (model: string, uri: vscode.Uri, range: vscode.Range) => {
      LLMAnalysisReportPanel.createOrShowPanel();
      // remove null check, better missing handling
      await LLMAnalysisReportPanel.currentPanel?.updatePanel(modelsInDocs.get(uri)!.get(range)!.id);
      record(context, TelemetryActions.llmAnalysisReportDone, { modelName: model });
    }
  );

  const disposableStackAnalysisCommand = vscode.commands.registerCommand(
    commands.STACK_ANALYSIS_COMMAND,
    // filePath must be string as this can be invoked from the editor
    async (filePath: string, isFromCA: boolean = false) => {
      // TODO: vscode.window.activeTextEditor may be null
      const fspath = filePath ? filePath : vscode.window.activeTextEditor!.document.uri.fsPath;
      const fileName = path.basename(fspath);
      if (isFromCA) {
        record(context, TelemetryActions.componentAnalysisVulnerabilityReportQuickfixOption, { manifest: fileName, fileName: fileName });
      }
      try {
        const metrics = await generateRHDAReport(context, tokenProvider, fspath, outputChannelDep);
        record(context, TelemetryActions.vulnerabilityReportDone, {
          manifest: fileName,
          fileName: fileName,
          provider: AnalysisMatcher.pathToConfig(vscode.Uri.file(fspath)),
          ...metrics
        });
      } catch (error) {
        // TODO: dont show raw message
        const message = applySettingNameMappings((error as Error).message);
        vscode.window.showErrorMessage(`RHDA error while analyzing ${filePath}: ${message}`);
        outputChannelDep.error(buildLogErrorMessage((error as Error)));
        record(context, TelemetryActions.vulnerabilityReportFailed, { manifest: fileName, fileName: fileName, error: message });
      }
    }
  );

  const disposableStackLogsCommand = vscode.commands.registerCommand(
    commands.STACK_LOGS_COMMAND,
    () => {
      if (outputChannelDep) {
        outputChannelDep.show();
      } else {
        vscode.window.showInformationMessage(StatusMessages.WIN_SHOW_LOGS);
      }
    }
  );

  const disposableTrackRecommendationAcceptance = vscode.commands.registerCommand(
    commands.TRACK_RECOMMENDATION_ACCEPTANCE_COMMAND,
    (packageName, version, fileName, sourceId) => {
      record(context, TelemetryActions.componentAnalysisRecommendationAccepted, { manifest: fileName, fileName: fileName, package: packageName, version: version, sourceId: sourceId });

      if (fileName === 'Dockerfile' || fileName === 'Containerfile') {
        redirectToRedHatCatalog();
      }
      if (fileName === 'pom.xml') {
        showRHRepositoryRecommendationNotification(sourceId);
      }
    }
  );

  registerStackAnalysisCommands(context, tokenProvider);
  registerGenerateSbomCommand(context);

  const disposableBatchAnalysisCommand = vscode.commands.registerCommand(
    commands.STACK_ANALYSIS_BATCH_COMMAND,
    async () => {
      const workspaceFolders = vscode.workspace.workspaceFolders;
      if (!workspaceFolders || workspaceFolders.length === 0) {
        vscode.window.showErrorMessage('No workspace folder is open. Open a workspace to run batch analysis.');
        return;
      }
      const workspaceRoot = workspaceFolders[0].uri.fsPath;
      try {
        await executeBatchStackAnalysis(tokenProvider, workspaceRoot, outputChannelDep);
        record(context, TelemetryActions.batchAnalysisDone, { workspace: workspaceRoot });
      } catch (error) {
        const message = applySettingNameMappings((error as Error).message);
        vscode.window.showErrorMessage(`RHDA batch analysis error: ${message}`);
        outputChannelDep.error(buildLogErrorMessage((error as Error)));
        record(context, TelemetryActions.batchAnalysisFailed, { workspace: workspaceRoot, error: message });
      }
    }
  );

  const showVulnerabilityFoundPrompt = async (msg: string, filePath: vscode.Uri) => {
    const fileName = path.basename(filePath.fsPath);
    const selection = await vscode.window.showWarningMessage(`${msg}`, PromptText.FULL_STACK_PROMPT_TEXT);
    if (selection === PromptText.FULL_STACK_PROMPT_TEXT) {
      record(context, TelemetryActions.vulnerabilityReportPopupOpened, { manifest: fileName, fileName: fileName });
      vscode.commands.executeCommand(commands.STACK_ANALYSIS_COMMAND, filePath.fsPath);
    } else {
      record(context, TelemetryActions.vulnerabilityReportPopupIgnored, { manifest: fileName, fileName: fileName });
    }
  };

  notifications.on('caNotification', (respData: CANotificationData) => {
    const notification = new CANotification(respData);
    caStatusBarProvider.showSummary(notification.statusText(), notification.origin());
    if (notification.hasWarning()) {
      showVulnerabilityFoundPrompt(notification.popupText(), notification.origin());
      record(context, TelemetryActions.componentAnalysisDone, {
        manifest: path.basename(notification.origin().fsPath),
        fileName: path.basename(notification.origin().fsPath),
        provider: AnalysisMatcher.pathToConfig(notification.origin()),
        ...respData.metrics
      });
    }
  });

  notifications.on('caError', (errorData: CANotificationData) => {
    const notification = new CANotification(errorData);
    caStatusBarProvider.setError();

    // Since CA is an automated feature, only warning message will be shown on failure
    vscode.window.showWarningMessage(`RHDA error while analyzing ${errorData.uri.fsPath}: ${notification.errorMsg()}`);

    // Record telemetry event
    record(context, TelemetryActions.componentAnalysisFailed, { manifest: path.basename(notification.origin().fsPath), fileName: path.basename(notification.origin().fsPath), error: notification.errorMsg() });
  });

  try {
    await globalConfig.authorizeRHDA(context);
  } catch (err) {
    vscode.window.showErrorMessage(`Failed to Authorize Red Hat Dependency Analytics extension: ${(err as Error).message}`);
    throw err;
  }

  context.subscriptions.push(
    disposableLLMAnalysisReportCommand,
    disposableStackAnalysisCommand,
    disposableBatchAnalysisCommand,
    disposableStackLogsCommand,
    disposableTrackRecommendationAcceptance,
    caStatusBarProvider,
  );

  vscode.workspace.onDidChangeConfiguration(() => {
    globalConfig.loadData();
  });
}

export async function activate(context: vscode.ExtensionContext): Promise<vscode.ExtensionContext> {
  outputChannelDep = new DepOutputChannel();
  outputChannelDep.info(`starting RHDA extension ${context.extension.packageJSON['version']}`);

  globalConfig.linkToSecretStorage(context);

  initTelemetry(context);

  const tokenProvider = new VSCodeTokenProvider(context);

  // Register authentication command (always available)
  const authenticateCommand = vscode.commands.registerCommand('rhda.authenticate', async () => {
    const existingToken = await getValidAccessToken(context);
    if (existingToken) {
      vscode.window.showInformationMessage('RHDA: Already authenticated!');
      caStatusBarProvider.showAuthenticated();
      return;
    }

    try {
      outputChannelDep.info('🔄 Starting authentication flow...');
      await performOIDCAuthorizationFlow(context);
    } catch (error) {
      outputChannelDep.error(`Authentication failed: ${buildLogErrorMessage(error as Error)}`);
      vscode.window.showErrorMessage(`RHDA: Authentication failed. ${buildNotificationErrorMessage(error as Error)}`);
      caStatusBarProvider.showAuthRequired(); // Keep showing auth required if failed
    }
  });
  context.subscriptions.push(authenticateCommand);

  // Check if user is already authenticated (optional)
  const existingToken = await getValidAccessToken(context);
  if (existingToken) {
    outputChannelDep.info('User authenticated');
    caStatusBarProvider.showAuthenticated();
  } else {
    outputChannelDep.info('User not authenticated (authentication is optional)');
    // TODO: When enabling OIDC auth, be sure to add the rhda.authenticate command to package.json
    //  {"command": "rhda.authenticate", "title": "Authenticate", "category": "Red Hat Dependency Analytics"}

    /* caStatusBarProvider.showAuthRequired();

    const neverShowAuthPrompt = context.globalState.get<boolean>('rhda-dont-show-auth-prompt', false);
    if (!neverShowAuthPrompt) {
      vscode.window.showInformationMessage(
        'RHDA: You can optionally authenticate for enhanced features.',
        'Authenticate',
        'Do not show again'
      ).then(selection => {
        if (selection === 'Authenticate') {
          performOIDCAuthorizationFlow(context).catch(error => {
            outputChannelDep.error(`Authentication failed: ${buildLogErrorMessage(error)}`);
            vscode.window.showErrorMessage(`RHDA: Authentication failed. ${buildNotificationErrorMessage(error as Error)}`);
          });
        } else if (selection === 'Do not show again') {
          context.globalState.update('rhda-dont-show-auth-prompt', true);
          outputChannelDep.info('User chose to never show authentication prompt again');
        }
      });
    } */
  }

  await enableExtensionFeatures(context, tokenProvider);

  return context;
}

/**
 * Deactivates the extension.
 */
export function deactivate(): Thenable<void> { return new Promise(resolve => resolve()); }

/**
 * Shows an update notification if the extension has been updated to a new version.
 * @param context - The extension context.
 * @returns A Promise that resolves once the notification has been displayed if needed.
 */
async function showUpdateNotification(context: vscode.ExtensionContext) {
  const packageJSON = vscode.extensions.getExtension(EXTENSION_QUALIFIED_ID)!.packageJSON;
  const version = packageJSON.version;
  const previousVersion = context.globalState.get<string>(GlobalState.VERSION);

  if (version === previousVersion) {
    return;
  }

  context.globalState.update(GlobalState.VERSION, version);

  const result = await vscode.window.showInformationMessage(
    `${packageJSON.displayName} has been updated to v${version} — check out what's new!`,
    'README',
    'Release Notes'
  );

  if (result !== undefined) {
    if (result === 'README') {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(packageJSON.homepage));
    } else if (result === 'Release Notes') {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(`${packageJSON.repository.url}/releases/tag/v${version}`));
    }
  }
}

/**
 * Redirects the user to the Red Hat certified image catalog website.
 */
function redirectToRedHatCatalog() {
  vscode.env.openExternal(vscode.Uri.parse(REDHAT_CATALOG));
}

/**
 * Shows a notification regarding Red Hat Dependency Analytics recommendations.
 * @param sourceId - The source identifier to determine if the recommendation is RHLW-sourced.
 */
function showRHRepositoryRecommendationNotification(sourceId?: string) {
  const rhlw = sourceId ? isRhlwSource(sourceId) : false;
  const repoName = rhlw ? 'Red Hat Lightwell Repository' : 'Red Hat GA Repository';
  const repoUrl = rhlw ? RHLW_MAVEN_REPOSITORY : REDHAT_MAVEN_REPOSITORY;
  const docUrl = rhlw ? RHLW_MAVEN_REPOSITORY_DOCUMENTATION_URL : REDHAT_MAVEN_REPOSITORY_DOCUMENTATION_URL;

  const msg = 'Important: If you apply Red Hat Dependency Analytics recommendations, ' +
    `make sure the ${repoName} (${repoUrl}) has been added to your project configuration. ` +
    'This ensures that the applied dependencies work correctly. ' +
    `Learn how to add the repository: [Click here](${docUrl})`;
  vscode.window.showWarningMessage(msg);
}

/**
 * Registers the Generate SBOM command.
 * @param context - The extension context.
 */
function registerGenerateSbomCommand(context: vscode.ExtensionContext) {
  const disposable = vscode.commands.registerCommand(
    commands.GENERATE_SBOM_COMMAND,
    async (uri?: vscode.Uri) => {
      const fileUri = uri || vscode.window.activeTextEditor?.document.uri;
      if (!fileUri) {
        vscode.window.showErrorMessage('No manifest file selected. Open or select a supported manifest file.');
        return;
      }

      if (fileUri.scheme !== 'file') {
        vscode.window.showErrorMessage('SBOM generation is only supported for local files.');
        return;
      }

      const filePath = fileUri.fsPath;
      const fileName = path.basename(filePath);

      const fileType = getFileType(filePath);
      if (!fileType || fileType === 'docker') {
        vscode.window.showErrorMessage(`File ${filePath} is not supported for SBOM generation.`);
        return;
      }

      try {
        const options = buildBaseOptions(fileUri);
        const sbom = await generateSbomService(filePath, options);

        const owningFolder = vscode.workspace.getWorkspaceFolder(fileUri)?.uri
          ?? vscode.Uri.file(path.dirname(filePath));
        const defaultUri = vscode.Uri.joinPath(owningFolder, 'bom.json');

        const saveUri = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { 'JSON': ['json'] },
        });

        if (!saveUri) {
          return;
        }

        const content = Buffer.from(JSON.stringify(sbom, null, 2), 'utf-8');
        await vscode.workspace.fs.writeFile(saveUri, content);

        vscode.window.showInformationMessage(`SBOM saved to ${saveUri.fsPath}`);
        record(context, TelemetryActions.sbomGenerationDone, { manifest: fileName, fileName: fileName });
      } catch (error) {
        vscode.window.showErrorMessage(`RHDA: Failed to generate SBOM. ${buildNotificationErrorMessage(error as Error)}`);
        outputChannelDep.error(`SBOM generation failed for ${filePath}: ${buildLogErrorMessage(error as Error)}`);
        record(context, TelemetryActions.sbomGenerationFailed, { manifest: fileName, fileName: fileName, error: (error as Error).message });
      }
    }
  );

  context.subscriptions.push(disposable);
}

/**
 * Registers stack analysis commands to track RHDA report generations.
 * @param context - The extension context.
 */
function registerStackAnalysisCommands(context: vscode.ExtensionContext, tokenProvider: TokenProvider) {

  const invokeFullStackReport = async (filePath: string) => {
    const fileName = path.basename(filePath);
    try {
      const metrics = await generateRHDAReport(context, tokenProvider, filePath, outputChannelDep);
      record(context, TelemetryActions.vulnerabilityReportDone, {
        manifest: fileName,
        fileName: fileName,
        provider: AnalysisMatcher.pathToConfig(vscode.Uri.file(filePath)),
        ...metrics
      });
    } catch (error) {
      const message = applySettingNameMappings((error as Error).message);
      vscode.window.showErrorMessage(`RHDA error while analyzing ${filePath}: ${message}`);
      outputChannelDep.error(buildLogErrorMessage((error as Error)));
      record(context, TelemetryActions.vulnerabilityReportFailed, { manifest: fileName, fileName: fileName, error: message });
    }
  };

  const recordAndInvoke = (origin: string, uri: vscode.Uri) => {
    // TODO: vscode.window.activeTextEditor may be null
    const fileUri = uri || vscode.window.activeTextEditor!.document.uri;
    const filePath = fileUri.fsPath;
    record(context, origin, { manifest: path.basename(filePath), fileName: path.basename(filePath) });
    invokeFullStackReport(filePath);
  };

  const registerCommand = (cmd: string, action: TelemetryActions) => {
    return vscode.commands.registerCommand(cmd, recordAndInvoke.bind(null, action));
  };

  const stackAnalysisCommands = [
    registerCommand(commands.STACK_ANALYSIS_FROM_EDITOR_COMMAND, TelemetryActions.vulnerabilityReportEditor),
    registerCommand(commands.STACK_ANALYSIS_FROM_EXPLORER_COMMAND, TelemetryActions.vulnerabilityReportExplorer),
    registerCommand(commands.STACK_ANALYSIS_FROM_PIE_BTN_COMMAND, TelemetryActions.vulnerabilityReportPieBtn),
    registerCommand(commands.STACK_ANALYSIS_FROM_STATUS_BAR_COMMAND, TelemetryActions.vulnerabilityReportStatusBar),
  ];

  context.subscriptions.push(...stackAnalysisCommands);
}