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
    expect(globalConfig.exhortMvnIncludeScopes).to.eq('compile,provided,runtime,system');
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
    expect(process.env['VSCEXT_TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.eq('compile,provided,runtime,system');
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
    { value: null, expected: 'compile,provided,runtime,system' },
    { value: 42, expected: 'compile,provided,runtime,system' },
    { value: { compile: true }, expected: 'compile,provided,runtime,system' },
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
}).beforeEach(() => {
  globalConfig.loadData();
});
