/* eslint-disable @typescript-eslint/no-unused-expressions */
import * as chai from 'chai';
import * as sinon from 'sinon';
import * as sinonChai from 'sinon-chai';
import * as vscode from 'vscode';

import { globalConfig } from '../src/config';
import { GlobalState } from '../src/constants';
import * as commands from '../src/commands';
import * as redhatTelemetry from '../src/redhatTelemetry';
import { context } from './vscontext.mock';
import * as exhortServices from '../src/exhortServices';
import { executeStackAnalysis } from '../src/stackAnalysis';
import { executeBatchStackAnalysis } from '../src/batchAnalysis';
import { DependencyReportPanel } from '../src/dependencyReportPanel';
import { DepOutputChannel } from '../src/depOutputChannel';
import { MockTokenProvider } from '../src/tokenProvider';
import { IDependencyProvider } from '../src/dependencyAnalysis/collector';
import { executeComponentAnalysis } from '../src/dependencyAnalysis/analysis';
import { rewireModule, cleanupRewireFiles } from './utils';

const expect = chai.expect;
chai.use(sinonChai);

suite('Config module', () => {
  let sandbox: sinon.SinonSandbox;

  const mockId = 'mockId';

  setup(() => {
    sandbox = sinon.createSandbox();
  });

  teardown(() => {
    sandbox.restore();
  });

  test('should initialize Config properties with default extension settings', async () => {
    expect(globalConfig.stackAnalysisCommand).to.eq(commands.STACK_ANALYSIS_COMMAND);
    expect(globalConfig.trackRecommendationAcceptanceCommand).to.eq(commands.TRACK_RECOMMENDATION_ACCEPTANCE_COMMAND);
    expect(globalConfig.utmSource).to.eq(GlobalState.UTM_SOURCE);
    expect(globalConfig.exhortProxyUrl).to.eq('');
    expect(globalConfig.matchManifestVersions).to.eq('true');
    expect(globalConfig.usePythonVirtualEnvironment).to.eq('false');
    expect(globalConfig.useGoMVS).to.eq('true');
    expect(globalConfig.enablePythonBestEffortsInstallation).to.eq('false');
    expect(globalConfig.usePipDepTree).to.eq('false');
    expect(globalConfig.vulnerabilityAlertSeverity).to.eq('Error');
    expect(globalConfig.rhdaReportFilePath).to.eq('/tmp/redhatDependencyAnalyticsReport.html');
    expect(globalConfig.exhortMvnPath).to.eq('mvn');
    expect(globalConfig.exhortMvnIncludeScopes).to.eq('compile,provided,system');
    expect(globalConfig.exhortGradlePath).to.eq('gradle');
    expect(globalConfig.exhortNpmPath).to.eq('npm');
    expect(globalConfig.exhortGoPath).to.eq('go');
    expect(globalConfig.exhortPython3Path).to.eq('python3');
    expect(globalConfig.exhortPip3Path).to.eq('pip3');
    expect(globalConfig.exhortPythonPath).to.eq('python');
    expect(globalConfig.exhortPipPath).to.eq('pip');
    expect(globalConfig.exhortUvPath).to.eq('uv');
    expect(globalConfig.exhortPoetryPath).to.eq('poetry');
    expect(globalConfig.exhortSyftPath).to.eq('syft');
    expect(globalConfig.exhortSyftConfigPath).to.eq('');
    expect(globalConfig.exhortSkopeoPath).to.eq('skopeo');
    expect(globalConfig.exhortSkopeoConfigPath).to.eq('');
    expect(globalConfig.exhortDockerPath).to.eq('docker');
    expect(globalConfig.exhortPodmanPath).to.eq('podman');
    expect(globalConfig.exhortImagePlatform).to.eq('');
    expect(globalConfig.batchConcurrency).to.eq(10);
    expect(globalConfig.continueOnError).to.eq(true);
    expect(globalConfig.batchMetadata).to.eq(true);
  });

  test('should pick up http.proxy setting after loadData()', async () => {
    // Given a configured http.proxy setting
    const httpConfig = vscode.workspace.getConfiguration('http');
    await httpConfig.update('proxy', 'http://proxy.example.com:8080', vscode.ConfigurationTarget.Global);

    // When loadData() is called
    globalConfig.loadData();

    // Then the proxy URL should be populated
    expect(globalConfig.exhortProxyUrl).to.eq('http://proxy.example.com:8080');

    // Cleanup
    await httpConfig.update('proxy', undefined, vscode.ConfigurationTarget.Global);
  });

  test('should return empty proxy URL when no proxy is configured', async () => {
    // Given no proxy is configured
    const httpConfig = vscode.workspace.getConfiguration('http');
    await httpConfig.update('proxy', undefined, vscode.ConfigurationTarget.Global);

    // When loadData() is called
    globalConfig.loadData();

    // Then the proxy URL should be empty
    expect(globalConfig.exhortProxyUrl).to.eq('');
  });

  test('should return empty proxy URL when proxySupport is off', async () => {
    // Given http.proxy is set but proxySupport is off
    const httpConfig = vscode.workspace.getConfiguration('http');
    await httpConfig.update('proxy', 'http://proxy.example.com:8080', vscode.ConfigurationTarget.Global);
    await httpConfig.update('proxySupport', 'off', vscode.ConfigurationTarget.Global);

    // When loadData() is called
    globalConfig.loadData();

    // Then the proxy URL should be empty
    expect(globalConfig.exhortProxyUrl).to.eq('');

    // Cleanup
    await httpConfig.update('proxy', undefined, vscode.ConfigurationTarget.Global);
    await httpConfig.update('proxySupport', undefined, vscode.ConfigurationTarget.Global);
  });

  test('should retrieve telemetry parameters from getTelemetryId and set process environment variables', async () => {
    sandbox.stub(redhatTelemetry, 'getTelemetryId').resolves(mockId);

    globalConfig.linkToSecretStorage({
      secrets: {
        onDidChange: sandbox.stub(),
        store: () => sandbox.stub() as any,
        get: async () => '',
        delete: () => sandbox.stub() as any
      }
    });

    await globalConfig.authorizeRHDA(context);

    expect(globalConfig.telemetryId).to.equal(mockId);

    expect(process.env['VSCEXT_STACK_ANALYSIS_COMMAND']).to.eq(commands.STACK_ANALYSIS_COMMAND);
    expect(process.env['VSCEXT_TRACK_RECOMMENDATION_ACCEPTANCE_COMMAND']).to.eq(commands.TRACK_RECOMMENDATION_ACCEPTANCE_COMMAND);
    expect(process.env['VSCEXT_UTM_SOURCE']).to.eq(GlobalState.UTM_SOURCE);
    expect(process.env['VSCEXT_PROXY_URL']).to.eq('');
    expect(process.env['VSCEXT_MATCH_MANIFEST_VERSIONS']).to.eq('true');
    expect(process.env['VSCEXT_USE_PYTHON_VIRTUAL_ENVIRONMENT']).to.eq('false');
    expect(process.env['VSCEXT_USE_GO_MVS']).to.eq('true');
    expect(process.env['VSCEXT_ENABLE_PYTHON_BEST_EFFORTS_INSTALLATION']).to.eq('false');
    expect(process.env['VSCEXT_USE_PIP_DEP_TREE']).to.eq('false');
    expect(process.env['VSCEXT_VULNERABILITY_ALERT_SEVERITY']).to.eq('Error');
    expect(process.env['VSCEXT_TRUSTIFY_DA_MVN_PATH']).to.eq('mvn');
    expect(process.env['VSCEXT_TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq('compile,provided,system');
    expect(process.env['VSCEXT_TRUSTIFY_DA_GRADLE_PATH']).to.eq('gradle');
    expect(process.env['VSCEXT_TRUSTIFY_DA_NPM_PATH']).to.eq('npm');
    expect(process.env['VSCEXT_TRUSTIFY_DA_GO_PATH']).to.eq('go');
    expect(process.env['VSCEXT_TRUSTIFY_DA_PYTHON3_PATH']).to.eq('python3');
    expect(process.env['VSCEXT_TRUSTIFY_DA_PIP3_PATH']).to.eq('pip3');
    expect(process.env['VSCEXT_TRUSTIFY_DA_PYTHON_PATH']).to.eq('python');
    expect(process.env['VSCEXT_TRUSTIFY_DA_PIP_PATH']).to.eq('pip');
    expect(process.env['VSCEXT_TRUSTIFY_DA_UV_PATH']).to.eq('uv');
    expect(process.env['VSCEXT_TRUSTIFY_DA_POETRY_PATH']).to.eq('poetry');
    expect(process.env['VSCEXT_TELEMETRY_ID']).to.equal(mockId);
    expect(process.env['VSCEXT_TRUSTIFY_DA_SYFT_PATH']).to.equal('syft');
    expect(process.env['VSCEXT_TRUSTIFY_DA_SYFT_CONFIG_PATH']).to.equal('');
    expect(process.env['VSCEXT_TRUSTIFY_DA_SKOPEO_PATH']).to.equal('skopeo');
    expect(process.env['VSCEXT_TRUSTIFY_DA_SKOPEO_CONFIG_PATH']).to.equal('');
    expect(process.env['VSCEXT_TRUSTIFY_DA_DOCKER_PATH']).to.equal('docker');
    expect(process.env['VSCEXT_TRUSTIFY_DA_PODMAN_PATH']).to.equal('podman');
    expect(process.env['VSCEXT_TRUSTIFY_DA_IMAGE_PLATFORM']).to.equal('');
    expect(process.env['VSCEXT_TRUSTIFY_DA_RECOMMENDATIONS_ENABLED']).to.equal('true');
  });

  /**
   * Verifies that TRUSTIFY_DA_RECOMMENDATIONS_ENABLED is set to 'false'
   * when recommendations.enabled is false.
   */
  test('should pass TRUSTIFY_DA_RECOMMENDATIONS_ENABLED=false when recommendations.enabled is false', async () => {
    // Given recommendations are disabled
    const rhdaConfig = vscode.workspace.getConfiguration('redHatDependencyAnalytics');
    await rhdaConfig.update('recommendations.enabled', false, vscode.ConfigurationTarget.Global);

    sandbox.stub(redhatTelemetry, 'getTelemetryId').resolves(mockId);

    globalConfig.linkToSecretStorage({
      secrets: {
        onDidChange: sandbox.stub(),
        store: () => sandbox.stub() as any,
        get: async () => '',
        delete: () => sandbox.stub() as any
      }
    });

    // When authorizing
    globalConfig.loadData();
    await globalConfig.authorizeRHDA(context);

    // Then the env var should be 'false'
    expect(process.env['VSCEXT_TRUSTIFY_DA_RECOMMENDATIONS_ENABLED']).to.equal('false');

    // Cleanup
    await rhdaConfig.update('recommendations.enabled', undefined, vscode.ConfigurationTarget.Global);
  });

  [
    { scopes: ['compile', 'runtime'], expected: 'compile,runtime' },
    { scopes: ['compile'], expected: 'compile' },
  ].forEach(({ scopes, expected }) => {
    /**
     * Verifies that a configured mvn.includeScopes selection is loaded and exported
     * as a comma-separated string rather than a JSON array.
     */
    test(`should load mvn.includeScopes ${JSON.stringify(scopes)} as '${expected}'`, async () => {
      // Given a configured Maven scope selection
      const rhdaConfig = vscode.workspace.getConfiguration('redHatDependencyAnalytics');
      await rhdaConfig.update('mvn.includeScopes', scopes, vscode.ConfigurationTarget.Global);
      sandbox.stub(redhatTelemetry, 'getTelemetryId').resolves(mockId);

      try {
        // When loading the configuration and setting the process environment
        globalConfig.loadData();
        await globalConfig.authorizeRHDA(context);

        // Then the selection is held and exported as a comma-separated string
        expect(globalConfig.exhortMvnIncludeScopes).to.eq(expected);
        expect(globalConfig.exhortMvnIncludeScopes).to.not.eq(JSON.stringify(scopes));
        expect(process.env['VSCEXT_TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(expected);
      } finally {
        await rhdaConfig.update('mvn.includeScopes', undefined, vscode.ConfigurationTarget.Global);
      }
    });
  });

  [
    { value: 'compile', expected: 'compile' },
    { value: null, expected: 'compile,provided,system' },
    { value: 42, expected: 'compile,provided,system' },
    { value: { compile: true }, expected: 'compile,provided,system' },
  ].forEach(({ value, expected }) => {
    /**
     * Verifies that a non-array mvn.includeScopes value hand-written in settings.json
     * does not throw: a plain string is treated as a single scope, anything else falls
     * back to the default selection.
     */
    test(`should load non-array mvn.includeScopes ${JSON.stringify(value)} as '${expected}'`, async () => {
      // Given a malformed Maven scope selection
      const rhdaConfig = vscode.workspace.getConfiguration('redHatDependencyAnalytics');
      await rhdaConfig.update('mvn.includeScopes', value, vscode.ConfigurationTarget.Global);

      try {
        // When loading the configuration
        globalConfig.loadData();

        // Then it resolves to the expected comma-separated selection
        expect(globalConfig.exhortMvnIncludeScopes).to.eq(expected);
      } finally {
        await rhdaConfig.update('mvn.includeScopes', undefined, vscode.ConfigurationTarget.Global);
      }
    });
  });

  /**
   * Verifies that mvn.includeScopes is declared resource-scoped, so each folder of a
   * multi-root workspace can select its own Maven scopes (VS Code defaults to window scope).
   */
  test('should declare mvn.includeScopes with resource scope', () => {
    // Given the extension manifest
    const packageJSON = vscode.extensions.getExtension('redhat.fabric8-analytics')!.packageJSON;

    // When looking up the mvn.includeScopes contribution
    const setting = packageJSON.contributes.configuration.properties['redHatDependencyAnalytics.mvn.includeScopes'];

    // Then it is resource-scoped
    expect(setting.scope).to.eq('resource');
  });

  [
    { value: ['compile', 'test'], expected: 'compile,test' },
    { value: 'runtime', expected: 'runtime' },
    { value: null, expected: 'compile,provided,system' },
  ].forEach(({ value, expected }) => {
    /**
     * Verifies that getMvnIncludeScopesFor reads mvn.includeScopes from the configuration
     * scoped to the given resource, so a folder-level value in a multi-root workspace applies,
     * and that it tolerates non-array values the same way loadData() does.
     */
    test(`should resolve mvn.includeScopes ${JSON.stringify(value)} for a resource as '${expected}'`, () => {
      // Given a resource whose scoped configuration holds a Maven scope selection
      const resource = vscode.Uri.file('/mock/folder/pom.xml');
      const getConfigurationStub = sandbox.stub(vscode.workspace, 'getConfiguration')
        .returns({ get: () => value } as unknown as vscode.WorkspaceConfiguration);

      // When resolving the scopes for that resource
      const scopes = globalConfig.getMvnIncludeScopesFor(resource);

      // Then the resource-scoped configuration is read and joined into a comma-separated selection
      expect(getConfigurationStub).to.have.been.calledOnceWith('redHatDependencyAnalytics', resource);
      expect(scopes).to.eq(expected);
    });
  });

  suite('Maven include-scopes forwarding', () => {
    const diagnosticsCompiledPath = 'out/src/dependencyAnalysis/diagnostics';
    const mockManifestUri = vscode.Uri.file('/mock/path/pom.xml');
    const mockWorkspaceRoot = '/mock/workspace/root';
    const mockReportHtml = '<html> mockResponse </html>';
    const mockMavenProvider: Partial<IDependencyProvider> = {
      collect: () => [],
      getEcosystem: () => 'maven',
    };
    const mockComponentAnalysisResponse: Partial<Awaited<ReturnType<typeof executeComponentAnalysis>>> = {
      dependencies: new Map(),
    };
    const outputChannel = new DepOutputChannel('test');

    let diagnosticsRewire: any;

    setup(async () => {
      diagnosticsRewire = await rewireModule(diagnosticsCompiledPath);
    });

    teardown(async () => {
      DependencyReportPanel.currentPanel?.dispose();
      cleanupRewireFiles(diagnosticsCompiledPath);
      await vscode.workspace.getConfiguration('redHatDependencyAnalytics')
        .update('mvn.includeScopes', undefined, vscode.ConfigurationTarget.Global);
    });

    [
      { scopes: ['compile', 'runtime'], expected: 'compile,runtime' },
      { scopes: ['compile'], expected: 'compile' },
    ].forEach(({ scopes, expected }) => {
      /**
       * Verifies that a configured mvn.includeScopes selection reaches the detailed-report,
       * batch and inline-diagnostics option-build sites with the same comma-separated value.
       */
      test(`should forward mvn.includeScopes ${JSON.stringify(scopes)} as '${expected}' on every analysis path`, async () => {
        // Given a configured Maven scope selection and stubbed client calls on every path
        await vscode.workspace.getConfiguration('redHatDependencyAnalytics')
          .update('mvn.includeScopes', scopes, vscode.ConfigurationTarget.Global);
        globalConfig.loadData();
        DependencyReportPanel.createOrShowWebviewPanel();
        const stackServiceStub = sandbox.stub(exhortServices, 'stackAnalysisService').resolves(mockReportHtml);
        const batchServiceStub = sandbox.stub(exhortServices, 'batchStackAnalysisService').resolves(mockReportHtml);
        const componentAnalysisStub = sandbox.stub().resolves(mockComponentAnalysisResponse);
        diagnosticsRewire.__Rewire__('analysis_1', { executeComponentAnalysis: componentAnalysisStub });

        // When running the detailed report, batch analysis and inline diagnostics
        await executeStackAnalysis(new MockTokenProvider(), mockManifestUri.fsPath, outputChannel);
        await executeBatchStackAnalysis(new MockTokenProvider(), mockWorkspaceRoot, outputChannel);
        await diagnosticsRewire.performDiagnostics(new MockTokenProvider(), mockManifestUri, '', mockMavenProvider);

        // Then every path receives the same comma-separated selection
        const stackOptions = stackServiceStub.firstCall.args[1];
        const batchOptions = batchServiceStub.firstCall.args[1];
        const diagnosticsOptions = componentAnalysisStub.firstCall.args[3];
        expect(exhortServices.buildBaseOptions()['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(expected);
        expect(stackOptions['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(expected);
        expect(batchOptions['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(expected);
        expect(diagnosticsOptions['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(expected);
        expect(diagnosticsOptions['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(stackOptions['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']);
      });
    });

    /**
     * Verifies that each analysis path resolves mvn.includeScopes for the resource it analyzes,
     * so folder-level values in a multi-root workspace are honored per manifest.
     */
    test('should resolve mvn.includeScopes for the analyzed resource on every analysis path', async () => {
      // Given a scope selection that differs per resource and stubbed client calls on every path
      sandbox.stub(globalConfig, 'getMvnIncludeScopesFor').callsFake((resource: vscode.Uri) => `scopes:${resource.fsPath}`);
      DependencyReportPanel.createOrShowWebviewPanel();
      const stackServiceStub = sandbox.stub(exhortServices, 'stackAnalysisService').resolves(mockReportHtml);
      const batchServiceStub = sandbox.stub(exhortServices, 'batchStackAnalysisService').resolves(mockReportHtml);
      const componentAnalysisStub = sandbox.stub().resolves(mockComponentAnalysisResponse);
      diagnosticsRewire.__Rewire__('analysis_1', { executeComponentAnalysis: componentAnalysisStub });

      // When running the detailed report, batch analysis and inline diagnostics
      await executeStackAnalysis(new MockTokenProvider(), mockManifestUri.fsPath, outputChannel);
      await executeBatchStackAnalysis(new MockTokenProvider(), mockWorkspaceRoot, outputChannel);
      await diagnosticsRewire.performDiagnostics(new MockTokenProvider(), mockManifestUri, '', mockMavenProvider);

      // Then the manifest paths use the manifest's selection and batch uses the workspace root's
      expect(stackServiceStub.firstCall.args[1]['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(`scopes:${mockManifestUri.fsPath}`);
      expect(componentAnalysisStub.firstCall.args[3]['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(`scopes:${mockManifestUri.fsPath}`);
      expect(batchServiceStub.firstCall.args[1]['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq(`scopes:${vscode.Uri.file(mockWorkspaceRoot).fsPath}`);
    });

    /** Verifies that the client's rejection of an invalid scope selection reaches the user-facing diagnostics notification. */
    test('should surface the client error for an invalid mvn.includeScopes selection in diagnostics', async () => {
      // Given the client rejects the forwarded scope selection
      const clientError = new Error('Maven include scopes rejected: unknown scope \'bogus\'');
      const notificationsMock = { emit: sandbox.stub() };
      diagnosticsRewire.__Rewire__('analysis_1', { executeComponentAnalysis: sandbox.stub().rejects(clientError) });
      diagnosticsRewire.__Rewire__('extension_1', { notifications: notificationsMock, outputChannelDep: { warn: sandbox.stub() } });

      // When running inline diagnostics
      await diagnosticsRewire.performDiagnostics(new MockTokenProvider(), mockManifestUri, '', mockMavenProvider);

      // Then the client's message is emitted to the error notification path
      expect(notificationsMock.emit).to.have.been.calledWith('caError', {
        errorMessage: 'Maven include scopes rejected: unknown scope \'bogus\'',
        uri: mockManifestUri,
      });
    });

    /** Verifies that the client's rejection of an invalid scope selection propagates out of the detailed-report path. */
    test('should propagate the client error for an invalid mvn.includeScopes selection from the detailed report', async () => {
      // Given the client rejects the forwarded scope selection
      const clientError = new Error('Maven include scopes rejected: unknown scope \'bogus\'');
      sandbox.stub(exhortServices, 'stackAnalysisService').rejects(clientError);

      // When running the detailed report
      const result = executeStackAnalysis(new MockTokenProvider(), mockManifestUri.fsPath, outputChannel);

      // Then the client's error propagates unchanged to the caller's notification handling
      await result.then(
        () => { throw new Error('should have thrown error'); },
        (error: Error) => { expect(error.message).to.eq('Maven include scopes rejected: unknown scope \'bogus\''); },
      );
    });
  });
}).beforeEach(() => {
  globalConfig.loadData();
});
