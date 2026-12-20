/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  POLICY_COMPATIBILITY_REMOVAL_COMPLETION_AUDIT_ARTIFACT_STATUS_IDS,
} from '../../services/policyCompatibilityRemovalCompletionAuditArtifact.mjs';
import {
  EVIDENCE_REGENERATION_MANIFEST_PATHS,
  EVIDENCE_REGENERATION_REVIEW_ARTIFACT_FINGERPRINT,
  buildEvidenceRegenerationExecutionPlan,
  buildEvidenceRegenerationExecutionPlanArtifact,
  buildEvidenceRegenerationNextBatchAuthorizationArtifact,
  buildEvidenceRegenerationValidationEvidence,
} from '../services/fixtures/policyCompatibilityRemovalEvidenceRegenerationFixtures.mjs';
import {
  NODE_FIXTURE_TEST_TIMEOUT_MS,
  assertNodeFixtureExited,
  runNodeFixture,
} from '../helpers/nodeFixtureProcess.mjs';
import { jest } from '@jest/globals';

// Nearly every test here runs the generator as a child process; Jest must outlast the hang guard.
jest.setTimeout(NODE_FIXTURE_TEST_TIMEOUT_MS);

const GENERATOR_PATH = fileURLToPath(
  new URL(
    '../../../../scripts/generate-policy-compatibility-removal-evidence.mjs',
    import.meta.url
  )
);
const GENERATED_AT = '2026-07-15T18:00:00.000Z';

function writeJson(rootPath, fileName, value) {
  const filePath = path.join(rootPath, '.artifacts', fileName);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
  return filePath;
}

async function buildGeneratorInputs({
  plan = buildEvidenceRegenerationExecutionPlan(),
  appliedPaths = EVIDENCE_REGENERATION_MANIFEST_PATHS,
} = {}) {
  const executionPlanArtifact = buildEvidenceRegenerationExecutionPlanArtifact({
    executionPlan: plan,
  });
  return {
    executionPlanArtifact,
    nextBatchAuthorizationArtifact:
      await buildEvidenceRegenerationNextBatchAuthorizationArtifact({
        plan,
        executionPlanArtifact,
        appliedPaths,
      }),
    validationEvidence: buildEvidenceRegenerationValidationEvidence(),
  };
}

async function runGenerator({
  fixtureRoot,
  callerRoot = fixtureRoot,
  executionPlanArtifact,
  nextBatchAuthorizationArtifact,
  reviewArtifactFingerprint = EVIDENCE_REGENERATION_REVIEW_ARTIFACT_FINGERPRINT,
  validationEvidence,
  allowBlocked = false,
  requireComplete = false,
  useRelativeArtifactPaths = false,
} = {}) {
  const executionPlanArtifactPath = executionPlanArtifact === undefined
    ? null
    : writeJson(
      fixtureRoot,
      'execution-plan-artifact.json',
      executionPlanArtifact
    );
  const authorizationArtifactPath = nextBatchAuthorizationArtifact === undefined
    ? null
    : writeJson(
      fixtureRoot,
      'next-batch-authorization-artifact.json',
      nextBatchAuthorizationArtifact
    );
  const validationEvidencePath = validationEvidence === undefined
    ? null
    : writeJson(
      fixtureRoot,
      'validation-evidence.json',
      validationEvidence
    );
  const outputPath = path.join(fixtureRoot, '.artifacts', 'evidence.json');
  const artifactOutputPath = path.join(
    fixtureRoot,
    '.artifacts',
    'completion-audit-artifact.json'
  );
  const toArgumentPath = filePath => (
    useRelativeArtifactPaths ? path.relative(fixtureRoot, filePath) : filePath
  );
  const args = [
    GENERATOR_PATH,
    '--cwd', fixtureRoot,
    '--output', toArgumentPath(outputPath),
    '--completion-audit-artifact-output', toArgumentPath(artifactOutputPath),
    '--generated-at', GENERATED_AT,
  ];

  if (executionPlanArtifactPath) {
    args.push('--execution-plan-artifact', toArgumentPath(executionPlanArtifactPath));
  }
  if (authorizationArtifactPath) {
    args.push('--next-batch-authorization-artifact', toArgumentPath(authorizationArtifactPath));
  }
  if (reviewArtifactFingerprint !== '') {
    args.push('--review-artifact-fingerprint', reviewArtifactFingerprint);
  }
  if (validationEvidencePath) {
    args.push('--validation-evidence', toArgumentPath(validationEvidencePath));
  }

  if (allowBlocked) {
    args.push('--allow-blocked');
  }
  if (requireComplete) {
    args.push('--require-complete');
  }

  const result = assertNodeFixtureExited(await runNodeFixture(args, {
    cwd: callerRoot,
  }));

  return {
    ...result,
    outputPath,
    artifactOutputPath,
    stdoutJson: result.stdout ? JSON.parse(result.stdout) : null,
  };
}

function writeOperationalReference(rootPath, manifestPath) {
  const consumerPath = path.join(rootPath, 'server', 'src', 'services', 'consumer.mjs');
  fs.mkdirSync(path.dirname(consumerPath), { recursive: true });
  fs.writeFileSync(
    consumerPath,
    `import '${manifestPath}';\nexport const consumer = true;\n`
  );
}

describe('generate-policy-compatibility-removal-evidence', () => {
  let fixtureRoot;
  let callerRoot;

  beforeEach(() => {
    fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'classifarr-evidence-regeneration-'));
    callerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'classifarr-evidence-regeneration-caller-'));
    [
      'client/src',
      'server/src',
      'scripts',
      'database/migrations',
    ].forEach(repositoryPath => {
      fs.mkdirSync(path.join(fixtureRoot, repositoryPath), { recursive: true });
    });
  });

  afterEach(() => {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
    fs.rmSync(callerRoot, { recursive: true, force: true });
  });

  test('exports one complete current evidence chain from coherent artifact inputs', async () => {
    const inputs = await buildGeneratorInputs();
    const result = await runGenerator({ fixtureRoot, requireComplete: true, ...inputs });
    const evidence = JSON.parse(fs.readFileSync(result.outputPath, 'utf8'));
    const completionAuditArtifact = JSON.parse(
      fs.readFileSync(result.artifactOutputPath, 'utf8')
    );

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdoutJson).toEqual(expect.objectContaining({
      statusId:
        POLICY_COMPATIBILITY_REMOVAL_COMPLETION_AUDIT_ARTIFACT_STATUS_IDS.COMPLETE,
      complete: true,
      validation: expect.objectContaining({ ok: true }),
    }));
    expect(evidence.completionAuditArtifact).toEqual(completionAuditArtifact);
    expect(evidence.pathState).toEqual(expect.objectContaining({
      existingCount: 0,
      removedCount: EVIDENCE_REGENERATION_MANIFEST_PATHS.length,
    }));
    expect(evidence.finalImportScan).toEqual(expect.objectContaining({
      completed: true,
      references: [],
    }));
  });

  test('resolves relative artifacts from --cwd instead of the caller directory', async () => {
    const inputs = await buildGeneratorInputs();
    const result = await runGenerator({
      fixtureRoot,
      callerRoot,
      requireComplete: true,
      useRelativeArtifactPaths: true,
      ...inputs,
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(fs.existsSync(result.outputPath)).toBe(true);
    expect(fs.existsSync(result.artifactOutputPath)).toBe(true);
    expect(fs.existsSync(path.join(callerRoot, '.artifacts', 'evidence.json'))).toBe(false);
    expect(fs.existsSync(
      path.join(callerRoot, '.artifacts', 'completion-audit-artifact.json')
    )).toBe(false);
  });

  test('keeps current remaining inventory observable while require-complete fails', async () => {
    const inputs = await buildGeneratorInputs({
      appliedPaths: [EVIDENCE_REGENERATION_MANIFEST_PATHS[1]],
    });
    const remainingPath = path.join(
      fixtureRoot,
      ...EVIDENCE_REGENERATION_MANIFEST_PATHS[0].split('/')
    );
    fs.mkdirSync(path.dirname(remainingPath), { recursive: true });
    fs.writeFileSync(remainingPath, 'export const retired = true;\n');

    const result = await runGenerator({ fixtureRoot, requireComplete: true, ...inputs });
    const evidence = JSON.parse(fs.readFileSync(result.outputPath, 'utf8'));

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.stdoutJson).toEqual(expect.objectContaining({
      statusId:
        POLICY_COMPATIBILITY_REMOVAL_COMPLETION_AUDIT_ARTIFACT_STATUS_IDS
          .REMAINING_INVENTORY,
      complete: false,
    }));
    expect(evidence.pathState.existingPaths)
      .toEqual([EVIDENCE_REGENERATION_MANIFEST_PATHS[0]]);
  });

  test('fails closed for predecessor plans and current operational references', async () => {
    const predecessorPlan = buildEvidenceRegenerationExecutionPlan({
      version: 'policy.compatibility_deletion_execution_plan.v0',
    });
    const predecessorInputs = await buildGeneratorInputs({ plan: predecessorPlan });
    const predecessorResult = await runGenerator({ fixtureRoot, ...predecessorInputs });

    expect(predecessorResult.error).toBeUndefined();
    expect(predecessorResult.status).toBe(1);
    expect(predecessorResult.stdoutJson).toBeNull();
    expect(predecessorResult.stderr).toContain('evidence regeneration is blocked');
    expect(fs.existsSync(predecessorResult.outputPath)).toBe(false);
    expect(fs.existsSync(predecessorResult.artifactOutputPath)).toBe(false);

    const referenceInputs = await buildGeneratorInputs();
    writeOperationalReference(fixtureRoot, EVIDENCE_REGENERATION_MANIFEST_PATHS[0]);
    const referenceResult = await runGenerator({ fixtureRoot, ...referenceInputs });

    expect(referenceResult.error).toBeUndefined();
    expect(referenceResult.status).toBe(1);
    expect(referenceResult.stdoutJson).toBeNull();
    expect(referenceResult.stderr).toContain('evidence regeneration is blocked');
    expect(fs.existsSync(referenceResult.outputPath)).toBe(false);
    expect(fs.existsSync(referenceResult.artifactOutputPath)).toBe(false);
  });

  test('fails closed when the current checkout cannot be fully scanned', async () => {
    const inputs = await buildGeneratorInputs();
    fs.rmSync(path.join(fixtureRoot, 'database'), { recursive: true, force: true });

    const result = await runGenerator({ fixtureRoot, ...inputs });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdoutJson).toBeNull();
    expect(result.stderr).toContain('evidence regeneration is blocked');
    expect(result.stderr).toContain('source_scan_incomplete');
    expect(fs.existsSync(result.outputPath)).toBe(false);
    expect(fs.existsSync(result.artifactOutputPath)).toBe(false);
  });

  test('writes bounded blocked diagnostics only with explicit operator allowance', async () => {
    const inputs = await buildGeneratorInputs();
    writeOperationalReference(fixtureRoot, EVIDENCE_REGENERATION_MANIFEST_PATHS[0]);

    const result = await runGenerator({ fixtureRoot, allowBlocked: true, ...inputs });
    const evidence = JSON.parse(fs.readFileSync(result.outputPath, 'utf8'));
    const completionAuditArtifact = JSON.parse(
      fs.readFileSync(result.artifactOutputPath, 'utf8')
    );

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.stdoutJson).toEqual(expect.objectContaining({
      statusId:
        POLICY_COMPATIBILITY_REMOVAL_COMPLETION_AUDIT_ARTIFACT_STATUS_IDS.BLOCKED,
      complete: false,
    }));
    expect(evidence.completionAuditArtifact).toEqual(completionAuditArtifact);
    expect(evidence.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({ riskId: 'final_scan_reference_found' }),
    ]));
    expect(evidence.sideEffects).toEqual(expect.objectContaining({
      filesDeleted: false,
      filesArchived: false,
      storageChanged: false,
      manifestWritten: false,
      gitCommandsRun: false,
    }));
  });

  test('reports missing approval-chain inputs only through explicit diagnostic allowance', async () => {
    const strictResult = await runGenerator({
      fixtureRoot,
      reviewArtifactFingerprint: '',
    });

    expect(strictResult.error).toBeUndefined();
    expect(strictResult.status).toBe(2);
    expect(strictResult.stdoutJson).toBeNull();
    expect(strictResult.stderr)
      .toContain('Missing required compatibility-removal evidence input(s)');
    expect(fs.existsSync(strictResult.outputPath)).toBe(false);
    expect(fs.existsSync(strictResult.artifactOutputPath)).toBe(false);

    const diagnosticResult = await runGenerator({
      fixtureRoot,
      allowBlocked: true,
      reviewArtifactFingerprint: '',
    });
    const evidence = JSON.parse(fs.readFileSync(diagnosticResult.outputPath, 'utf8'));

    expect(diagnosticResult.error).toBeUndefined();
    expect(diagnosticResult.status).toBe(1);
    expect(diagnosticResult.stderr).toBe('');
    expect(diagnosticResult.stdoutJson).toEqual(expect.objectContaining({
      statusId:
        POLICY_COMPATIBILITY_REMOVAL_COMPLETION_AUDIT_ARTIFACT_STATUS_IDS.BLOCKED,
      complete: false,
      inputEvidence: {
        executionPlanArtifactProvided: false,
        nextBatchAuthorizationArtifactProvided: false,
        reviewArtifactFingerprintProvided: false,
        validationEvidenceProvided: false,
      },
    }));
    expect(evidence.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({ riskId: 'execution_plan_artifact_missing' }),
      expect.objectContaining({
        riskId: 'next_batch_authorization_artifact_missing',
      }),
      expect.objectContaining({ riskId: 'review_artifact_fingerprint_missing' }),
      expect.objectContaining({ riskId: 'validation_evidence_missing' }),
    ]));
    expect(evidence.riskCount).toBe(4);
    expect(evidence.completionAuditArtifact).toBeNull();
    expect(evidence.validation).toEqual(expect.objectContaining({ ok: true }));
    expect(fs.existsSync(diagnosticResult.artifactOutputPath)).toBe(false);
    expect(evidence.sideEffects).toEqual(expect.objectContaining({
      filesDeleted: false,
      filesArchived: false,
      storageChanged: false,
      manifestWritten: false,
      gitCommandsRun: false,
    }));
  });

  test('fails closed when a raw nested execution plan is supplied as the artifact', async () => {
    const inputs = await buildGeneratorInputs();
    const result = await runGenerator({
      fixtureRoot,
      ...inputs,
      executionPlanArtifact: inputs.executionPlanArtifact.executionPlan,
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdoutJson).toBeNull();
    expect(result.stderr).toContain('evidence regeneration is blocked');
    expect(result.stderr).toContain('execution_plan_artifact_invalid');
    expect(fs.existsSync(result.outputPath)).toBe(false);
    expect(fs.existsSync(result.artifactOutputPath)).toBe(false);
  });

  test.each([
    ['pre-v2', artifact => {
      artifact.version = 'policy.post_removal_runtime_evidence_artifact.v1';
    }, 'runtime_evidence_contract_unsupported'],
    ['missing-plan-binding', artifact => {
      delete artifact.evidence.applyEvidence.removalReview
        .executionPlanArtifactFingerprint;
    }, 'execution_plan_fingerprint_missing'],
    ['cross-plan-binding', artifact => {
      artifact.evidence.applyEvidence.removalReview
        .executionPlanArtifactFingerprint = 'c'.repeat(64);
    }, 'execution_plan_fingerprint_mismatch'],
  ])(
    'does not regenerate public evidence from %s runtime evidence',
    async (caseId, alterRuntimeEvidence, expectedReasonId) => {
      const inputs = await buildGeneratorInputs();
      const nextBatchAuthorizationArtifact = structuredClone(
        inputs.nextBatchAuthorizationArtifact
      );
      alterRuntimeEvidence(nextBatchAuthorizationArtifact.runtimeEvidenceArtifact);
      const strictRoot = path.join(fixtureRoot, `${caseId}-strict`);
      const strictResult = await runGenerator({
        fixtureRoot: strictRoot,
        ...inputs,
        nextBatchAuthorizationArtifact,
      });

      expect(strictResult.error).toBeUndefined();
      expect(strictResult.status).toBe(1);
      expect(strictResult.stdoutJson).toBeNull();
      expect(strictResult.stderr).toContain('requires current runtime evidence');
      expect(strictResult.stderr).toContain(expectedReasonId);
      expect(fs.existsSync(strictResult.outputPath)).toBe(false);
      expect(fs.existsSync(strictResult.artifactOutputPath)).toBe(false);

      const diagnosticRoot = path.join(fixtureRoot, `${caseId}-diagnostic`);
      const diagnosticResult = await runGenerator({
        fixtureRoot: diagnosticRoot,
        ...inputs,
        nextBatchAuthorizationArtifact,
        allowBlocked: true,
      });
      const diagnostic = JSON.parse(
        fs.readFileSync(diagnosticResult.outputPath, 'utf8')
      );

      expect(diagnosticResult.error).toBeUndefined();
      expect(diagnosticResult.status).toBe(1);
      expect(diagnostic).toEqual(expect.objectContaining({
        statusId: 'blocked',
        authoritative: false,
        exporterId: 'evidence_regeneration',
        runtimeEvidenceContract: expect.objectContaining({
          reasonIds: expect.arrayContaining([expectedReasonId]),
        }),
        nextStep: expect.objectContaining({
          stepId: 'regenerate_current_runtime_evidence',
        }),
      }));
      expect(JSON.stringify(diagnostic)).not.toContain(
        EVIDENCE_REGENERATION_MANIFEST_PATHS[0]
      );
      expect(fs.existsSync(diagnosticResult.artifactOutputPath)).toBe(false);
    }
  );
});
