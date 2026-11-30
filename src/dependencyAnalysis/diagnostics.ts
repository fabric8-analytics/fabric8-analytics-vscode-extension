/* --------------------------------------------------------------------------------------------
 * Copyright (c) Red Hat
 * Licensed under the Apache-2.0 License. See License.txt in the project root for license information.
 * ------------------------------------------------------------------------------------------ */
'use strict';

import { Dependency, DependencyMap, IDependencyProvider, getRange } from '../dependencyAnalysis/collector';
import { IPositionedContext } from '../positionTypes';
import { executeComponentAnalysis, DependencyData } from './analysis';
import { isRedHatSource } from './sourceDetection';
import { Vulnerability } from '../vulnerability';
import { VERSION_PLACEHOLDER, RHDA_DIAGNOSTIC_SOURCE } from '../constants';
import { clearCodeActionsMap, registerCodeAction, generateSwitchToRecommendedVersionAction, generateUpdateManifestLicenseAction } from '../codeActionHandler';
import { buildLogErrorMessage, buildNotificationErrorMessage } from '../utils';
import { AbstractDiagnosticsPipeline } from '../diagnosticsPipeline';
import { Diagnostic, DiagnosticSeverity, Uri } from 'vscode';
import { notifications, outputChannelDep } from '../extension';
import { globalConfig } from '../config';
import { Options } from '@trustify-da/trustify-da-javascript-client';
import { TokenProvider } from '../tokenProvider';
import { LicenseDiagnosticsPipeline } from './licenseDiagnostics';

/**
 * Implementation of DiagnosticsPipeline interface.
 * @typeparam DependencyData - The type of elements in the dependency data array.
 */
class DiagnosticsPipeline extends AbstractDiagnosticsPipeline<DependencyData> {

  /**
   * Creates an instance of DiagnosticsPipeline.
   * @param dependencyMap - The dependency map containing information about dependencies derived from the dependency manifest.
   * @param diagnosticFilePath - The path to the manifest file to retrieve diagnostics from.
   */
  constructor(private dependencyMap: DependencyMap, diagnosticFilePath: Uri) {
    super(diagnosticFilePath);
  }

  /**
   * Adds a license diagnostic to the diagnostics array.
   * @param diagnostic - The diagnostic to add.
   */
  addLicenseDiagnostic(diagnostic: Diagnostic) {
    this.diagnostics.push(diagnostic);
  }

  /**
   * Runs diagnostics on dependencies.
   * @param dependencies - A map containing dependency data by reference string.
   * @param ecosystem - The name of the ecosystem in which dependencies are being analyzed.
   */
  runDiagnostics(dependencies: Map<string, DependencyData[]>, ecosystem: string) {
    dependencies.forEach((dependencyData, ref) => {
      const dependencyRef = ref.split('@')[0];
      const dependency = this.dependencyMap.get(dependencyRef);

      if (dependency) {
        const sortedData = [...dependencyData].sort((a, b) => {
          const aRh = isRedHatSource(a.sourceId) ? 0 : 1;
          const bRh = isRedHatSource(b.sourceId) ? 0 : 1;
          return aRh - bRh;
        });

        const vulnerability = new Vulnerability(getRange(dependency, ecosystem), ref, sortedData);

        const vulnerabilityDiagnostic = vulnerability.getDiagnostic();
        if (vulnerabilityDiagnostic.severity === DiagnosticSeverity.Information && !globalConfig.recommendationsEnabled) {
          return;
        }

        this.diagnostics.push(vulnerabilityDiagnostic);

        const loc = vulnerabilityDiagnostic.range.start.line + '|' + vulnerabilityDiagnostic.range.start.character;

        sortedData.forEach(dd => {
          const actionRef = vulnerabilityDiagnostic.severity === DiagnosticSeverity.Information
            ? dd.recommendationRef
            : dd.remediationRef;
          if (actionRef) {
            this.createCodeAction(dependency, loc, actionRef, dependency.context, dd.sourceId, vulnerabilityDiagnostic, dd.recommendationSourceId);
          }

          if (vulnerabilityDiagnostic.severity !== DiagnosticSeverity.Information) {
            for (const option of dd.fixOptions) {
              const label = option.advisoryId
                ? `Switch to version ${option.version} (${option.advisoryId})`
                : `Switch to version ${option.version}`;
              this.createCodeAction(dependency, loc, option.ref, dependency.context, dd.sourceId, vulnerabilityDiagnostic, '', label);
            }
          }

          for (const vuln of dd.issues) {
            if (vuln.id) {
              this.vulns.add(vuln.id!);
            }
          }
        });
      }
    });
  }

  /**
   * Creates a code action.
   * @param loc - Location of code action effect.
   * @param ref - The reference name of the recommended package.
   * @param context - Dependency context object.
   * @param sourceId - Source ID.
   * @param vulnerabilityDiagnostic - Vulnerability diagnostic object.
   * @param recommendationSourceId - Optional recommendation source identifier.
   * @private
   */
  private createCodeAction(dependency: Dependency, loc: string, ref: string, context: IPositionedContext | undefined, sourceId: string, vulnerabilityDiagnostic: Diagnostic, recommendationSourceId: string = '', explicitTitle?: string) {
    const packageName = ref.split('@')[0];
    const switchToVersion = ref.split('@')[1];
    const versionReplacementString = context ? context.value.replace(VERSION_PLACEHOLDER, switchToVersion) : switchToVersion;
    let title: string;
    if (explicitTitle) {
      title = explicitTitle;
    } else if (recommendationSourceId) {
      title = `Switch to version ${switchToVersion} (${recommendationSourceId})`;
    } else {
      title = `Switch to version ${switchToVersion} for ${sourceId}`;
    }
    const codeAction = generateSwitchToRecommendedVersionAction(title, packageName, switchToVersion, versionReplacementString, vulnerabilityDiagnostic, this.diagnosticFilePath, dependency.version, sourceId);
    registerCodeAction(this.diagnosticFilePath, loc, codeAction);
  }
}

/**
 * Performs diagnostics on the provided manifest file contents.
 * @param diagnosticFilePath - The path to the manifest file.
 * @param contents - The contents of the manifest file.
 * @param provider - The dependency provider of the corresponding ecosystem.
 * @returns A Promise that resolves when diagnostics are completed.
 */
async function performDiagnostics(tokenProvider: TokenProvider, diagnosticFilePath: Uri, contents: string, provider: IDependencyProvider) {
  try {
    // Define configuration options for the component analysis request
    const options: Options = {
      'TRUSTIFY_DA_TOKEN': await tokenProvider.getToken() ?? '',
      'TRUSTIFY_TELEMETRY_ID': globalConfig.telemetryId ?? '',
      'TRUSTIFY_DA_BACKEND_URL': globalConfig.backendUrl,
      'TRUSTIFY_DA_SOURCE': globalConfig.utmSource,
      'MATCH_MANIFEST_VERSIONS': globalConfig.matchManifestVersions,
      'TRUSTIFY_DA_PROXY_URL': globalConfig.exhortProxyUrl,
      'TRUSTIFY_DA_PYTHON_VIRTUAL_ENV': globalConfig.usePythonVirtualEnvironment,
      'TRUSTIFY_DA_GO_MVS_LOGIC_ENABLED': globalConfig.useGoMVS,
      'TRUSTIFY_DA_PYTHON_INSTALL_BEST_EFFORTS': globalConfig.enablePythonBestEffortsInstallation,
      'TRUSTIFY_DA_PIP_USE_DEP_TREE': globalConfig.usePipDepTree,
      'TRUSTIFY_DA_MVN_PATH': globalConfig.exhortMvnPath,
      'TRUSTIFY_DA_PREFER_MVNW': globalConfig.exhortPreferMvnw,
      'TRUSTIFY_DA_MVN_ARGS': globalConfig.exhortMvnArgs,
      'TRUSTIFY_DA_MVN_INCLUDE_SCOPES': globalConfig.getMvnIncludeScopesFor(diagnosticFilePath),
      'TRUSTIFY_DA_GRADLE_PATH': globalConfig.exhortGradlePath,
      'TRUSTIFY_DA_NPM_PATH': globalConfig.exhortNpmPath,
      'TRUSTIFY_DA_YARN_PATH': globalConfig.exhortYarnPath,
      'TRUSTIFY_DA_PNPM_PATH': globalConfig.exhortPnpmPath,
      'TRUSTIFY_DA_GO_PATH': globalConfig.exhortGoPath,
      'TRUSTIFY_DA_PYTHON3_PATH': globalConfig.exhortPython3Path,
      'TRUSTIFY_DA_PIP3_PATH': globalConfig.exhortPip3Path,
      'TRUSTIFY_DA_PYTHON_PATH': globalConfig.exhortPythonPath,
      'TRUSTIFY_DA_PIP_PATH': globalConfig.exhortPipPath,
      'TRUSTIFY_DA_POETRY_PATH': globalConfig.exhortPoetryPath,
      'TRUSTIFY_DA_UV_PATH': globalConfig.exhortUvPath,
      'TRUSTIFY_DA_CARGO_PATH': globalConfig.exhortCargoPath,
      'TRUSTIFY_DA_LICENSE_CHECK': globalConfig.licenseCheckEnabled.toString(),
      'TRUSTIFY_DA_RECOMMENDATIONS_ENABLED': globalConfig.recommendationsEnabled ? 'true' : 'false',
    };

    const dependencies = provider.collect(contents);
    const ecosystem = provider.getEcosystem();
    const dependencyMap = new DependencyMap(dependencies);

    const diagnosticsPipeline = new DiagnosticsPipeline(dependencyMap, diagnosticFilePath);
    diagnosticsPipeline.clearDiagnostics();

    const response = await executeComponentAnalysis(tokenProvider, diagnosticFilePath, provider, options);

    clearCodeActionsMap(diagnosticFilePath);

    diagnosticsPipeline.runDiagnostics(response.dependencies, ecosystem);

    // Handle license checking if enabled
    const incompatibleLicenseCount = processLicenseDiagnostics(
      response.licenseSummary,
      provider,
      contents,
      diagnosticFilePath,
      dependencyMap,
      diagnosticsPipeline
    );

    diagnosticsPipeline.reportDiagnostics(response.metrics, incompatibleLicenseCount);
  } catch (error) {
    outputChannelDep.warn(`component analysis error: ${buildLogErrorMessage(error as Error)}`);
    notifications.emit('caError', {
      errorMessage: buildNotificationErrorMessage(error as Error),
      uri: diagnosticFilePath,
    });
  }
}

/**
 * Processes license-related diagnostics for the analysis response.
 */
function processLicenseDiagnostics(
  licenseSummary: any,
  provider: IDependencyProvider,
  contents: string,
  diagnosticFilePath: Uri,
  dependencyMap: DependencyMap,
  diagnosticsPipeline: DiagnosticsPipeline
): number {
  if (!globalConfig.licenseCheckEnabled || !licenseSummary) {
    return 0;
  }

  const incompatibleLicenseCount = licenseSummary.incompatibleDependencies?.length || 0;

  processLicenseMismatch(
    licenseSummary,
    provider,
    contents,
    diagnosticFilePath,
    diagnosticsPipeline
  );

  processIncompatibleDependencies(
    licenseSummary,
    dependencyMap,
    provider.getEcosystem(),
    diagnosticsPipeline
  );

  return incompatibleLicenseCount;
}

/**
 * Processes license mismatch diagnostics between manifest and LICENSE file.
 */
function processLicenseMismatch(
  licenseSummary: any,
  provider: IDependencyProvider,
  contents: string,
  diagnosticFilePath: Uri,
  diagnosticsPipeline: DiagnosticsPipeline
): void {
  const projectLicense = licenseSummary.projectLicense;
  if (!projectLicense?.manifest || !projectLicense.mismatch) {
    return;
  }

  const licenseFieldPosition = provider.extractLicensePosition?.(contents);
  if (!licenseFieldPosition) {
    return;
  }

  const licenseDiagnosticsPipeline = new LicenseDiagnosticsPipeline();

  const licenseDiagnostic = licenseDiagnosticsPipeline.checkLicenseMismatch(
    licenseSummary,
    licenseFieldPosition
  );

  if (!licenseDiagnostic) {
    return;
  }

  diagnosticsPipeline.addLicenseDiagnostic(licenseDiagnostic);

  registerLicenseMismatchCodeAction(
    projectLicense,
    licenseDiagnostic,
    licenseFieldPosition,
    diagnosticFilePath
  );
}

/**
 * Registers a code action to update the manifest license from the LICENSE file.
 */
function registerLicenseMismatchCodeAction(
  projectLicense: any,
  diagnostic: Diagnostic,
  licenseFieldPosition: any,
  diagnosticFilePath: Uri
): void {
  if (!projectLicense.file) {
    return;
  }

  const fileLicense = projectLicense.file.expression ||
    projectLicense.file.name ||
    (projectLicense.file.identifiers && projectLicense.file.identifiers.length > 0
      ? projectLicense.file.identifiers[0].id
      : undefined) ||
    'unknown';

  const updateManifestAction = generateUpdateManifestLicenseAction(
    fileLicense,
    diagnostic,
    diagnosticFilePath
  );

  const loc = `${licenseFieldPosition.position.line - 1}|${licenseFieldPosition.position.column - 1}`;
  registerCodeAction(diagnosticFilePath, loc, updateManifestAction);
}

/**
 * Processes diagnostics for dependencies with incompatible licenses.
 */
function processIncompatibleDependencies(
  licenseSummary: any,
  dependencyMap: DependencyMap,
  ecosystem: string,
  diagnosticsPipeline: DiagnosticsPipeline
): void {
  const incompatibleDeps = licenseSummary.incompatibleDependencies;
  if (!incompatibleDeps || incompatibleDeps.length === 0) {
    return;
  }

  const projectLicenseName = licenseSummary.projectLicense?.manifest?.name ||
    licenseSummary.projectLicense?.file?.name ||
    'unknown';

  incompatibleDeps.forEach((incompatible: any) => {
    // Extract package name from PURL (e.g., pkg:maven/org.example/mylib@1.0 -> org.example:mylib)
    const purlMatch = incompatible.purl.match(/pkg:[^/]+\/([^@]+)/);
    if (!purlMatch) {
      return;
    }

    const packageRef = purlMatch[1];
    const dependency = dependencyMap.get(packageRef);

    if (dependency) {
      const licenseNames = (incompatible.licenses as any)
        ?.map((license: any) => license.name || license.id)
        .join(', ') || 'unknown';
      const message = `⚠️ License compatibility warning\n\n` +
        `Dependency license: ${licenseNames}\n` +
        `Project license: ${projectLicenseName}\n\n` +
        `${incompatible.reason || 'This dependency may require relicensing if distributed.'}`;

      const range = getRange(dependency, ecosystem);
      const licenseDiagnostic: Diagnostic = {
        severity: DiagnosticSeverity.Warning,
        range: range,
        message: message,
        source: RHDA_DIAGNOSTIC_SOURCE,
        code: 'incompatible-license'
      };

      diagnosticsPipeline.addLicenseDiagnostic(licenseDiagnostic);
      outputChannelDep.info(`[LICENSE DEBUG] Created incompatible license diagnostic for ${packageRef}`);
    }
  });
}

export { performDiagnostics };