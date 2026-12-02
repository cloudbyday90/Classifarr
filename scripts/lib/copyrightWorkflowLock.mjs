/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

export const copyrightWorkflowPath = '.github/workflows/copyright-compliance.yml';

const reviewedRepositories = new Map([
  ['actions/checkout', 197814629],
  ['actions/setup-node', 189476904],
]);
const reviewedOwner = 44036562;
const shaPattern = /^[a-f0-9]{40}$/;
const tagPattern = /^v[0-9]+\.[0-9]+\.[0-9]+$/;

function hasKeys(value, keys) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key)));
}

export function validateCopyrightWorkflowLock(workflow, lock) {
  const job = workflow?.jobs?.['copyright-check'];
  if (!hasKeys(workflow?.jobs, ['copyright-check']) || !Array.isArray(job?.steps)
      || Object.hasOwn(job, 'uses')) {
    throw new Error('Expected the single Copyright Compliance job.');
  }

  const directPins = job.steps.filter(step => step && Object.hasOwn(step, 'uses')).map(step => step.uses);
  if (directPins.length !== reviewedRepositories.size || directPins.some(pin => typeof pin !== 'string')) {
    throw new Error('Expected both direct actions from Copyright Compliance.');
  }

  const scope = lock?.workflows?.[copyrightWorkflowPath];
  if (!hasKeys(lock, ['version', 'workflows', 'dependencies']) || lock.version !== 'v0.0.3'
      || !hasKeys(lock.workflows, [copyrightWorkflowPath])
      || !Array.isArray(scope) || scope.length !== directPins.length
      || new Set(scope).size !== scope.length || !directPins.every(pin => scope.includes(pin))
      || !hasKeys(lock.dependencies, directPins)) {
    throw new Error('Lockfile must cover exactly the direct Copyright Compliance actions.');
  }

  const repositories = new Set();
  for (const pin of directPins) {
    const [repository, sha, ...remainder] = pin.split('@');
    const entry = lock.dependencies[pin];
    const id = reviewedRepositories.get(repository);
    if (!id || repositories.has(repository) || !shaPattern.test(sha) || remainder.length) {
      throw new Error('Copyright Compliance requires the two reviewed full action SHAs.');
    }
    if (!hasKeys(entry, ['ref', 'commit', 'owner_id', 'repo_id'])
        || typeof entry.ref !== 'string' || !tagPattern.test(entry.ref) || entry.commit !== `sha1-${sha}`) {
      throw new Error(`Lockfile commit or release reference is invalid for ${repository}.`);
    }
    if (entry.owner_id !== reviewedOwner || entry.repo_id !== id) {
      throw new Error(`Lockfile owner or repository identity differs for ${repository}.`);
    }
    repositories.add(repository);
  }
  return [...repositories];
}

export async function verifyCopyrightWorkflowLock(workflow, lock, { request = fetch, token } = {}) {
  const repositories = validateCopyrightWorkflowLock(workflow, lock);
  await Promise.all(repositories.map(async repository => {
    let metadata;
    try {
      const response = await request(`https://api.github.com/repos/${repository}`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (response.status !== 200) {
        throw new Error('Metadata request failed.');
      }
      metadata = await response.json();
    } catch {
      throw new Error(`GitHub repository metadata is unavailable for ${repository}.`);
    }

    if (metadata?.full_name !== repository || metadata.owner?.login !== 'actions'
        || metadata.owner.id !== reviewedOwner || metadata.id !== reviewedRepositories.get(repository)) {
      throw new Error(`GitHub owner or repository identity differs for ${repository}.`);
    }
  }));
  return repositories.length;
}
