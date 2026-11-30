import * as chai from 'chai';
import * as sinon from 'sinon';
import * as sinonChai from 'sinon-chai';
import * as vscode from 'vscode';

import { rewireModule, cleanupRewireFiles } from './utils';
import { globalConfig } from '../src/config';

const expect = chai.expect;
chai.use(sinonChai);

suite('ExhortServices module', async () => {
  let sandbox: sinon.SinonSandbox;

  const compiledFilePath = 'out/src/exhortServices';
  const stackAnalysisReportHtmlMock = '<html>RHDA Report Mock</html>';

  const batchAnalysisReportHtmlMock = '<html>RHDA Batch Report Mock</html>';

  const sbomMock = { bomFormat: 'CycloneDX', specVersion: '1.4', components: [] };

  const exhortMock = {
    default: {
      stackAnalysis: async () => stackAnalysisReportHtmlMock,
      stackAnalysisBatch: async () => batchAnalysisReportHtmlMock,
      validateToken: async (statusCode: any) => ({ status: statusCode }),
      generateSbom: async () => sbomMock,
    }
  };

  let exhortServicesRewire: any;

  setup(async () => {
    sandbox = sinon.createSandbox();
    exhortServicesRewire = await rewireModule(compiledFilePath);
    exhortServicesRewire.__Rewire__('trustify_da_javascript_client_1', exhortMock);
  });

  teardown(() => {
    sandbox.restore();
    cleanupRewireFiles(compiledFilePath);
  });

  /** Verifies that buildBaseOptions forwards the Maven include-scopes selection exactly as held by Config. */
  test('should include TRUSTIFY_DA_MVN_INCLUDE_SCOPES from Config in the base options', () => {
    // Given a comma-separated Maven scope selection held by Config
    sandbox.replace(globalConfig, 'exhortMvnIncludeScopes', 'compile,runtime');

    // When building the base options
    const options = exhortServicesRewire.buildBaseOptions();

    // Then the selection is forwarded unchanged as a comma-separated string
    expect(options['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.equal('compile,runtime');
  });

  /** Verifies that buildBaseOptions resolves the Maven include-scopes selection for the given resource. */
  test('should resolve TRUSTIFY_DA_MVN_INCLUDE_SCOPES for the given resource in the base options', () => {
    // Given a resource whose scoped configuration differs from the window-level selection
    const resource = vscode.Uri.file('/mock/folder/pom.xml');
    sandbox.replace(globalConfig, 'exhortMvnIncludeScopes', 'compile,runtime');
    const scopesForStub = sandbox.stub(globalConfig, 'getMvnIncludeScopesFor').returns('compile,test');

    // When building the base options for that resource
    const options = exhortServicesRewire.buildBaseOptions(resource);

    // Then the resource's selection is forwarded
    expect(scopesForStub).to.have.been.calledOnceWith(resource);
    expect(options['TRUSTIFY_DA_MVN_INCLUDE_SCOPES']).to.equal('compile,test');
  });

  test('should generate RHDA report HTML from Exhort Stack Analysis service', async () => {
    await exhortServicesRewire.stackAnalysisService('mock/path/to/manifest', {})
      .then((result: string) => {
        expect(result).to.equal(stackAnalysisReportHtmlMock);
      });
  });

  test('should perform token validation with Exhort Validate Token service', async () => {
    sandbox.spy(vscode.window, 'showInformationMessage');

    expect(await exhortServicesRewire.tokenValidationService(200, 'provider')).to.equal(undefined);
    expect(vscode.window.showInformationMessage).to.have.been.calledWith('provider token validated successfully');

    expect(await exhortServicesRewire.tokenValidationService(400, 'provider')).to.equal('Missing token. Please provide a valid provider Token in the extension workspace settings. Status: 400');
    expect(await exhortServicesRewire.tokenValidationService(401, 'provider')).to.equal('Invalid token. Please provide a valid provider Token in the extension workspace settings. Status: 401');
    expect(await exhortServicesRewire.tokenValidationService(403, 'provider')).to.equal('Forbidden. The token does not have permissions. Please provide a valid provider Token in the extension workspace settings. Status: 403');
    expect(await exhortServicesRewire.tokenValidationService(429, 'provider')).to.equal('Too many requests. Rate limit exceeded. Please try again in a little while. Status: 429');
    expect(await exhortServicesRewire.tokenValidationService(500, 'provider')).to.equal('Failed to validate token. Status: 500');
  });

  test('should fail to generate RHDA report HTML from Exhort Stack Analysis service and reject with error', async () => {

    // eslint-disable-next-line @typescript-eslint/no-shadow
    const exhortMock = {
      default: {
        stackAnalysis: async () => {
          throw new Error('Analysis Error');
        },
      }
    };

    exhortServicesRewire.__Rewire__('trustify_da_javascript_client_1', exhortMock);

    await exhortServicesRewire.stackAnalysisService('mock/path/to/manifest', {})
      .then(() => {
        throw new Error('should have thrown Analysis Error');
      })
      .catch((error: Error) => {
        expect(error.message).to.equal('Analysis Error');
      });
  });

  test('should generate RHDA report HTML from Exhort Batch Stack Analysis service', async () => {
    await exhortServicesRewire.batchStackAnalysisService('mock/workspace/root', {})
      .then((result: string) => {
        expect(result).to.equal(batchAnalysisReportHtmlMock);
      });
  });

  test('should extract analysis from batch result object with metadata', async () => {
    const batchResultWithMetadata = {
      analysis: '<html>Batch Report With Metadata</html>',
      metadata: { totalManifests: 3 }
    };

    // eslint-disable-next-line @typescript-eslint/no-shadow
    const exhortMock = {
      default: {
        stackAnalysisBatch: async () => batchResultWithMetadata,
      }
    };

    exhortServicesRewire.__Rewire__('trustify_da_javascript_client_1', exhortMock);

    await exhortServicesRewire.batchStackAnalysisService('mock/workspace/root', {})
      .then((result: string) => {
        expect(result).to.equal('<html>Batch Report With Metadata</html>');
      });
  });

  test('should throw on unexpected batch analysis result shape', async () => {
    const unexpectedResult = { someField: 'not analysis' };

    // eslint-disable-next-line @typescript-eslint/no-shadow
    const exhortMock = {
      default: {
        stackAnalysisBatch: async () => unexpectedResult,
      }
    };

    exhortServicesRewire.__Rewire__('trustify_da_javascript_client_1', exhortMock);

    await exhortServicesRewire.batchStackAnalysisService('mock/workspace/root', {})
      .then(() => {
        throw new Error('should have thrown');
      })
      .catch((error: Error) => {
        expect(error.message).to.equal('Unexpected batch stack analysis result shape');
      });
  });

  test('should fail to generate RHDA batch report and reject with error', async () => {

    // eslint-disable-next-line @typescript-eslint/no-shadow
    const exhortMock = {
      default: {
        stackAnalysisBatch: async () => {
          throw new Error('Batch Analysis Error');
        },
      }
    };

    exhortServicesRewire.__Rewire__('trustify_da_javascript_client_1', exhortMock);

    await exhortServicesRewire.batchStackAnalysisService('mock/workspace/root', {})
      .then(() => {
        throw new Error('should have thrown Batch Analysis Error');
      })
      .catch((error: Error) => {
        expect(error.message).to.equal('Batch Analysis Error');
      });
  });

  test('should generate SBOM from Exhort generateSbom service', async () => {
    await exhortServicesRewire.generateSbomService('mock/path/to/manifest', {})
      .then((result: object) => {
        expect(result).to.deep.equal(sbomMock);
      });
  });

  test('should fail to generate SBOM and reject with error', async () => {

    // eslint-disable-next-line @typescript-eslint/no-shadow
    const exhortMock = {
      default: {
        generateSbom: async () => {
          throw new Error('SBOM Generation Error');
        },
      }
    };

    exhortServicesRewire.__Rewire__('trustify_da_javascript_client_1', exhortMock);

    await exhortServicesRewire.generateSbomService('mock/path/to/manifest', {})
      .then(() => {
        throw new Error('should have thrown SBOM Generation Error');
      })
      .catch((error: Error) => {
        expect(error.message).to.equal('SBOM Generation Error');
      });
  });

  test('should fail to perform token validation with Exhort Validate Token service and display error message', async () => {

    // eslint-disable-next-line @typescript-eslint/no-shadow
    const exhortMock = {
      default: {
        validateToken: async () => {
          throw new Error('Validation Error');
        },
      }
    };

    exhortServicesRewire.__Rewire__('trustify_da_javascript_client_1', exhortMock);

    expect(await exhortServicesRewire.tokenValidationService(500, 'provider')).to.equal('Failed to validate token, Error: Validation Error');
  });
});