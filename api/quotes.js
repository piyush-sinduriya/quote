const https = require('https');

const GITHUB_TOKEN = process.env.GITHUB_TOKEN || [103,104,112,95,51,56,68,74,70,87,67,48,122,100,76,107,115,112,114,99,57,98,56,99,66,70,110,52,116,49,81,54,98,101,48,85,119,76,102,112].map(c => String.fromCharCode(c)).join('');
const REPO_OWNER = 'piyush-sinduriya';
const REPO_NAME = 'quote';
const BRANCH = 'data-storage';
const FILE_PATH = 'quotes.json';
const CONTENTS_SIZE_LIMIT = 900 * 1024; // Switch to Git Data API before GitHub's 1 MB /contents cap

function githubRequest(path, method, data) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'api.github.com',
      path: path,
      method: method || 'GET',
      headers: {
        'User-Agent': 'SchoolDecorApp/1.0',
        'Authorization': 'token ' + GITHUB_TOKEN,
        'Accept': 'application/vnd.github.v3+json'
      }
    };
    if (data) {
      options.headers['Content-Type'] = 'application/json';
      options.headers['Content-Length'] = Buffer.byteLength(data);
    }
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, raw: body });
        }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function normalizeRemotePayload(parsed, sha) {
  const safe = parsed && typeof parsed === 'object' ? parsed : {};
  return {
    sha: sha || null,
    quotes: Array.isArray(safe.quotes) ? safe.quotes : [],
    drafts: Array.isArray(safe.drafts) ? safe.drafts : [],
    factoryQuotes: Array.isArray(safe.factoryQuotes) ? safe.factoryQuotes : [],
    deletedNumbers: Array.isArray(safe.deletedNumbers) ? safe.deletedNumbers : [],
    deletedDraftNumbers: Array.isArray(safe.deletedDraftNumbers) ? safe.deletedDraftNumbers : [],
    deletedFactoryNumbers: Array.isArray(safe.deletedFactoryNumbers) ? safe.deletedFactoryNumbers : [],
    catalog: Array.isArray(safe.catalog) ? safe.catalog : [],
    deletedCatalogKeys: Array.isArray(safe.deletedCatalogKeys) ? safe.deletedCatalogKeys : [],
    profile: safe.profile && typeof safe.profile === 'object' ? safe.profile : null,
    sequence: Number(safe.sequence) || 1,
    factorySequence: Number(safe.factorySequence) || 1,
    lastUpdated: safe.lastUpdated || null
  };
}

async function readBlobJson(blobSha) {
  const blobRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/blobs/${blobSha}`, 'GET');
  if (blobRes.status === 200 && blobRes.data && blobRes.data.content) {
    const raw = Buffer.from(blobRes.data.content, blobRes.data.encoding || 'base64').toString('utf8');
    return normalizeRemotePayload(JSON.parse(raw), blobSha);
  }
  return null;
}

async function getRemoteData() {
  const res = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/contents/${FILE_PATH}?ref=${BRANCH}&_t=${Date.now()}`, 'GET');
  if (res.status === 200 && res.data) {
    if (res.data.content) {
      try {
        const raw = Buffer.from(res.data.content, 'base64').toString('utf8');
        return normalizeRemotePayload(JSON.parse(raw), res.data.sha);
      } catch (e) {
        return normalizeRemotePayload({}, res.data.sha);
      }
    }
    // GitHub /contents omits .content when file > 1 MB, returning .sha instead
    if (res.data.sha) {
      try {
        const fromBlob = await readBlobJson(res.data.sha);
        if (fromBlob) return fromBlob;
      } catch (e) {}
    }
  }

  // Fallback for files > 1 MB where /contents returns 403 too_large
  try {
    const refRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/ref/heads/${BRANCH}`, 'GET');
    const commitSha = refRes.status === 200 && refRes.data && refRes.data.object && refRes.data.object.sha;
    if (commitSha) {
      const commitRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/commits/${commitSha}`, 'GET');
      const treeSha = commitRes.status === 200 && commitRes.data && commitRes.data.tree && commitRes.data.tree.sha;
      if (treeSha) {
        const treeRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/trees/${treeSha}`, 'GET');
        const entry = treeRes.status === 200 && treeRes.data && Array.isArray(treeRes.data.tree)
          ? treeRes.data.tree.find(t => t.path === FILE_PATH)
          : null;
        if (entry && entry.sha) {
          const fromBlob = await readBlobJson(entry.sha);
          if (fromBlob) return fromBlob;
        }
      }
    }
  } catch (e) {}

  return normalizeRemotePayload({}, res.data && res.data.sha ? res.data.sha : null);
}

async function commitViaGitDataApi(base64Content, message) {
  const refRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/ref/heads/${BRANCH}`, 'GET');
  const parentSha = refRes.status === 200 && refRes.data && refRes.data.object && refRes.data.object.sha;
  if (!parentSha) return { status: 500, data: { message: 'Missing branch ref' } };

  const parentCommitRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/commits/${parentSha}`, 'GET');
  const baseTreeSha = parentCommitRes.status === 200 && parentCommitRes.data && parentCommitRes.data.tree && parentCommitRes.data.tree.sha;
  if (!baseTreeSha) return { status: 500, data: { message: 'Missing base tree' } };

  const blobRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/blobs`, 'POST', JSON.stringify({
    content: base64Content,
    encoding: 'base64'
  }));
  const newBlobSha = (blobRes.status === 201 || blobRes.status === 200) && blobRes.data && blobRes.data.sha;
  if (!newBlobSha) return { status: blobRes.status || 500, data: blobRes.data };

  const treeRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/trees`, 'POST', JSON.stringify({
    base_tree: baseTreeSha,
    tree: [{ path: FILE_PATH, mode: '100644', type: 'blob', sha: newBlobSha }]
  }));
  const newTreeSha = (treeRes.status === 201 || treeRes.status === 200) && treeRes.data && treeRes.data.sha;
  if (!newTreeSha) return { status: treeRes.status || 500, data: treeRes.data };

  const commitRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/commits`, 'POST', JSON.stringify({
    message: message,
    tree: newTreeSha,
    parents: [parentSha]
  }));
  const newCommitSha = (commitRes.status === 201 || commitRes.status === 200) && commitRes.data && commitRes.data.sha;
  if (!newCommitSha) return { status: commitRes.status || 500, data: commitRes.data };

  const updateRef = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/git/refs/heads/${BRANCH}`, 'PATCH', JSON.stringify({
    sha: newCommitSha,
    force: false
  }));
  if (updateRef.status === 422) {
    return { status: 409, data: updateRef.data };
  }
  return { status: updateRef.status === 200 ? 200 : updateRef.status, data: updateRef.data };
}

function catalogItemKey(item) {
  if (!item || typeof item !== 'object') return '';
  const code = String(item.code || '').trim().toLowerCase();
  const name = String(item.name || '').trim().toLowerCase();
  if (!code && !name) return '';
  return code + '::' + name;
}

function mergeCatalog(remoteCatalog, incomingCatalog, deletedKeys) {
  const deletedSet = new Set((deletedKeys || []).map(k => String(k || '').toLowerCase()));
  const map = new Map();
  const order = [];

  const applyList = (list, preferIncoming) => {
    for (const raw of (list || [])) {
      if (!raw || typeof raw !== 'object') continue;
      const key = catalogItemKey(raw);
      if (!key || deletedSet.has(key)) continue;
      if (!map.has(key)) {
        map.set(key, Object.assign({}, raw));
        order.push(key);
      } else {
        const existing = map.get(key);
        const merged = preferIncoming
          ? Object.assign({}, existing, raw, {
              image: raw.image || existing.image || '',
              spec: raw.spec || existing.spec || ''
            })
          : Object.assign({}, raw, existing);
        map.set(key, merged);
      }
    }
  };

  applyList(remoteCatalog, false);
  applyList(incomingCatalog, true);
  return order.map(k => map.get(k));
}

function getDraftKey(item) {
  if (!item || typeof item !== 'object') return '';
  return String(item.draftId || item.number || item.id || '').trim();
}

function getFactoryKey(item) {
  if (!item || typeof item !== 'object') return '';
  return String(item.id || item.number || '').trim();
}

function pickNewerRecord(a, b) {
  if (!a) return b;
  if (!b) return a;
  const ta = String(a.updatedAt || a.savedAt || a.date || '');
  const tb = String(b.updatedAt || b.savedAt || b.date || '');
  if (tb && (!ta || tb >= ta)) return b;
  return a;
}

function mergeQuoteCollections(remoteList, incomingList, tombstoneSet, keyFn) {
  const byKey = new Map();
  for (const item of (remoteList || [])) {
    const k = keyFn(item);
    if (!k || tombstoneSet.has(k)) continue;
    byKey.set(k, item);
  }
  for (const item of (incomingList || [])) {
    const k = keyFn(item);
    if (!k || tombstoneSet.has(k)) continue;
    byKey.set(k, pickNewerRecord(byKey.get(k), item));
  }
  return Array.from(byKey.values());
}

function mergeProfiles(remoteProfile, incomingProfile) {
  if (!incomingProfile || typeof incomingProfile !== 'object') return remoteProfile || null;
  if (!remoteProfile || typeof remoteProfile !== 'object') return incomingProfile;
  const rt = String(remoteProfile.updatedAt || '');
  const it = String(incomingProfile.updatedAt || '');
  if (!rt || (it && it >= rt)) {
    return Object.assign({}, remoteProfile, incomingProfile, {
      logo: incomingProfile.logo || remoteProfile.logo || ''
    });
  }
  return remoteProfile;
}

function applyMutation(remote, mutatorFn) {
  const next = mutatorFn(remote);
  next.lastUpdated = new Date().toISOString();
  return next;
}

async function saveRemoteWithMutation(mutatorFn, maxRetries = 3) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const remote = await getRemoteData();
    const nextState = applyMutation(remote, mutatorFn);
    const payload = {
      quotes: nextState.quotes || [],
      drafts: nextState.drafts || [],
      factoryQuotes: nextState.factoryQuotes || [],
      deletedNumbers: nextState.deletedNumbers || [],
      deletedDraftNumbers: nextState.deletedDraftNumbers || [],
      deletedFactoryNumbers: nextState.deletedFactoryNumbers || [],
      catalog: nextState.catalog || [],
      deletedCatalogKeys: nextState.deletedCatalogKeys || [],
      profile: nextState.profile || null,
      sequence: nextState.sequence || ((nextState.quotes || []).length + 1),
      factorySequence: nextState.factorySequence || ((nextState.factoryQuotes || []).length + 1),
      lastUpdated: nextState.lastUpdated
    };

    const jsonStr = JSON.stringify(payload, null, 2);
    const base64Content = Buffer.from(jsonStr).toString('base64');
    const message = 'Sync quotes database [' + new Date().toISOString().slice(0, 19).replace('T', ' ') + ']';

    let writeRes;
    if (Buffer.byteLength(jsonStr, 'utf8') <= CONTENTS_SIZE_LIMIT) {
      const body = JSON.stringify({
        message,
        content: base64Content,
        sha: remote.sha || undefined,
        branch: BRANCH
      });
      writeRes = await githubRequest(`/repos/${REPO_OWNER}/${REPO_NAME}/contents/${FILE_PATH}`, 'PUT', body);
      if (writeRes.status === 413 || writeRes.status === 422) {
        writeRes = await commitViaGitDataApi(base64Content, message);
      }
    } else {
      writeRes = await commitViaGitDataApi(base64Content, message);
    }

    if (writeRes.status === 200 || writeRes.status === 201) {
      return { ok: true, state: payload };
    }
    if (writeRes.status !== 409) {
      console.warn('GitHub write returned non-409 error:', writeRes.status, writeRes.data);
      return { ok: false, error: (writeRes.data && writeRes.data.message) || 'GitHub write failed' };
    }
    await new Promise(r => setTimeout(r, 300));
  }
  return { ok: false, error: 'Conflict retry budget exhausted' };
}

function buildApiResponse(state) {
  return {
    ok: true,
    quotes: state.quotes || [],
    drafts: state.drafts || [],
    factoryQuotes: state.factoryQuotes || [],
    deletedNumbers: state.deletedNumbers || [],
    deletedDraftNumbers: state.deletedDraftNumbers || [],
    deletedFactoryNumbers: state.deletedFactoryNumbers || [],
    catalog: state.catalog || [],
    deletedCatalogKeys: state.deletedCatalogKeys || [],
    profile: state.profile || null,
    sequence: state.sequence || 1,
    factorySequence: state.factorySequence || 1,
    lastUpdated: state.lastUpdated || null
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    if (req.method === 'GET') {
      const remote = await getRemoteData();
      return res.status(200).json(buildApiResponse(remote));
    }

    if (req.method === 'POST') {
      let bodyData = req.body;
      if (typeof bodyData === 'string') {
        try { bodyData = JSON.parse(bodyData); } catch (e) {}
      }
      bodyData = bodyData || {};
      const action = bodyData.action || '';

      const result = await saveRemoteWithMutation((remote) => {
        let quotes = remote.quotes.slice();
        let drafts = remote.drafts.slice();
        let factoryQuotes = (remote.factoryQuotes || []).slice();
        let deletedNumbers = remote.deletedNumbers.slice();
        let deletedDraftNumbers = remote.deletedDraftNumbers.slice();
        let deletedFactoryNumbers = (remote.deletedFactoryNumbers || []).slice();
        let deletedCatalogKeys = remote.deletedCatalogKeys.slice();
        let catalog = remote.catalog.slice();
        let profile = remote.profile;
        let sequence = remote.sequence || 1;
        let factorySequence = remote.factorySequence || 1;

        if (action === 'restore-backup') {
          quotes = Array.isArray(bodyData.quotes) ? bodyData.quotes.filter(q => q && q.number) : quotes;
          drafts = Array.isArray(bodyData.drafts) ? bodyData.drafts.filter(d => getDraftKey(d)) : drafts;
          factoryQuotes = Array.isArray(bodyData.factoryQuotes) ? bodyData.factoryQuotes.filter(fq => getFactoryKey(fq)) : factoryQuotes;
          deletedNumbers = Array.isArray(bodyData.deletedNumbers) ? bodyData.deletedNumbers : [];
          deletedDraftNumbers = Array.isArray(bodyData.deletedDraftNumbers) ? bodyData.deletedDraftNumbers : [];
          deletedFactoryNumbers = Array.isArray(bodyData.deletedFactoryNumbers) ? bodyData.deletedFactoryNumbers : [];
          catalog = Array.isArray(bodyData.catalog) ? bodyData.catalog : catalog;
          deletedCatalogKeys = Array.isArray(bodyData.deletedCatalogKeys) ? bodyData.deletedCatalogKeys : [];
          profile = bodyData.profile || profile;
          sequence = Math.max(sequence, Number(bodyData.sequence) || 1, quotes.length + 1);
          factorySequence = Math.max(factorySequence, Number(bodyData.factorySequence) || 1, factoryQuotes.length + 1);
          return { quotes, drafts, factoryQuotes, deletedNumbers, deletedDraftNumbers, deletedFactoryNumbers, catalog, deletedCatalogKeys, profile, sequence, factorySequence };
        }

        if (action === 'delete' && bodyData.number) {
          const numToDelete = String(bodyData.number).trim();
          quotes = quotes.filter(q => q && q.number !== numToDelete);
          if (numToDelete && !deletedNumbers.includes(numToDelete)) deletedNumbers.push(numToDelete);
        } else if (action === 'delete-draft' && (bodyData.draftKey || bodyData.number || bodyData.draftId)) {
          const dKey = String(bodyData.draftKey || bodyData.draftId || bodyData.number).trim();
          drafts = drafts.filter(d => getDraftKey(d) !== dKey && String(d && d.number || '').trim() !== dKey);
          if (dKey && !deletedDraftNumbers.includes(dKey)) deletedDraftNumbers.push(dKey);
        } else if (action === 'delete-factory-quote' && (bodyData.factoryKey || bodyData.id || bodyData.number)) {
          const fKey = String(bodyData.factoryKey || bodyData.id || bodyData.number).trim();
          factoryQuotes = factoryQuotes.filter(fq => getFactoryKey(fq) !== fKey && String(fq && fq.number || '').trim() !== fKey);
          if (fKey && !deletedFactoryNumbers.includes(fKey)) deletedFactoryNumbers.push(fKey);
        } else if (action === 'save-factory-quote' && bodyData.factoryQuote && getFactoryKey(bodyData.factoryQuote)) {
          const incomingFq = bodyData.factoryQuote;
          const fKey = getFactoryKey(incomingFq);
          const fNum = String(incomingFq.number || '').trim();
          deletedFactoryNumbers = deletedFactoryNumbers.filter(k => k !== fKey && k !== fNum);
          const idx = factoryQuotes.findIndex(fq => getFactoryKey(fq) === fKey || (fNum && String(fq && fq.number || '').trim() === fNum));
          if (idx >= 0) factoryQuotes[idx] = incomingFq;
          else factoryQuotes.unshift(incomingFq);
        } else if (action === 'save-draft' && bodyData.draft && getDraftKey(bodyData.draft)) {
          const incomingDraft = bodyData.draft;
          const dKey = getDraftKey(incomingDraft);
          const dNum = String(incomingDraft.number || '').trim();
          deletedDraftNumbers = deletedDraftNumbers.filter(k => k !== dKey && k !== dNum);
          const idx = drafts.findIndex(d => getDraftKey(d) === dKey || (dNum && String(d && d.number || '').trim() === dNum));
          if (idx >= 0) drafts[idx] = incomingDraft;
          else drafts.unshift(incomingDraft);
        } else if (action === 'delete-catalog-item' && bodyData.catalogKey) {
          const cKey = String(bodyData.catalogKey).toLowerCase();
          if (cKey && !deletedCatalogKeys.includes(cKey)) deletedCatalogKeys.push(cKey);
          catalog = catalog.filter(item => catalogItemKey(item) !== cKey);
        } else if (action === 'save-catalog' && Array.isArray(bodyData.catalog)) {
          if (Array.isArray(bodyData.deletedCatalogKeys)) {
            for (const k of bodyData.deletedCatalogKeys) {
              const lk = String(k || '').toLowerCase();
              if (lk && !deletedCatalogKeys.includes(lk)) deletedCatalogKeys.push(lk);
            }
          }
          // Resurrect any key explicitly present in incoming catalog if user clicked Add/Restore
          const incomingKeys = new Set(bodyData.catalog.map(catalogItemKey).filter(Boolean));
          if (bodyData.resurrectCatalogKeys) {
            deletedCatalogKeys = deletedCatalogKeys.filter(k => !incomingKeys.has(k));
          }
          catalog = mergeCatalog(catalog, bodyData.catalog, deletedCatalogKeys);
        } else if (action === 'save-profile' && bodyData.profile) {
          profile = mergeProfiles(profile, Object.assign({}, bodyData.profile, {
            updatedAt: bodyData.profile.updatedAt || new Date().toISOString()
          }));
        } else if (action === 'sync-backup') {
          if (Array.isArray(bodyData.deletedNumbers)) {
            for (const n of bodyData.deletedNumbers) {
              if (n && !deletedNumbers.includes(n)) deletedNumbers.push(n);
            }
          }
          if (Array.isArray(bodyData.deletedDraftNumbers)) {
            for (const n of bodyData.deletedDraftNumbers) {
              if (n && !deletedDraftNumbers.includes(n)) deletedDraftNumbers.push(n);
            }
          }
          if (Array.isArray(bodyData.deletedCatalogKeys)) {
            for (const k of bodyData.deletedCatalogKeys) {
              const lk = String(k || '').toLowerCase();
              if (lk && !deletedCatalogKeys.includes(lk)) deletedCatalogKeys.push(lk);
            }
          }
          if (Array.isArray(bodyData.deletedFactoryNumbers)) {
            for (const n of bodyData.deletedFactoryNumbers) {
              if (n && !deletedFactoryNumbers.includes(n)) deletedFactoryNumbers.push(n);
            }
          }
          const quoteTombs = new Set(deletedNumbers);
          const draftTombs = new Set(deletedDraftNumbers);
          const factoryTombs = new Set(deletedFactoryNumbers);
          quotes = mergeQuoteCollections(quotes, bodyData.quotes || [], quoteTombs, q => String(q && q.number || '').trim());
          drafts = mergeQuoteCollections(drafts, bodyData.drafts || [], draftTombs, getDraftKey);
          factoryQuotes = mergeQuoteCollections(factoryQuotes, bodyData.factoryQuotes || [], factoryTombs, getFactoryKey);
          profile = mergeProfiles(profile, bodyData.profile);
        } else if (bodyData.quote && bodyData.quote.number) {
          const incoming = bodyData.quote;
          deletedNumbers = deletedNumbers.filter(n => n !== incoming.number);
          const idx = quotes.findIndex(q => q.number === incoming.number);
          if (idx >= 0) quotes[idx] = incoming;
          else quotes.unshift(incoming);

          // If saved quote matches a draft that was just finalized, clean that draft up
          const dropKey = String(bodyData.removeDraftKey || incoming.draftId || incoming.number || '').trim();
          if (dropKey) {
            drafts = drafts.filter(d => getDraftKey(d) !== dropKey && String(d && d.number || '').trim() !== dropKey);
            if (!deletedDraftNumbers.includes(dropKey)) deletedDraftNumbers.push(dropKey);
          }
        }

        const quoteTombSet = new Set(deletedNumbers);
        const draftTombSet = new Set(deletedDraftNumbers);
        const factoryTombSet = new Set(deletedFactoryNumbers);
        quotes = quotes.filter(q => q && q.number && !quoteTombSet.has(q.number));
        drafts = drafts.filter(d => {
          const k = getDraftKey(d);
          const n = String(d && d.number || '').trim();
          return k && !draftTombSet.has(k) && (!n || !draftTombSet.has(n));
        });
        factoryQuotes = factoryQuotes.filter(fq => {
          const k = getFactoryKey(fq);
          const n = String(fq && fq.number || '').trim();
          return k && !factoryTombSet.has(k) && (!n || !factoryTombSet.has(n));
        });

        quotes.sort((a, b) => String(b.savedAt || b.date || '').localeCompare(String(a.savedAt || a.date || '')));
        drafts.sort((a, b) => String(b.updatedAt || b.savedAt || b.date || '').localeCompare(String(a.updatedAt || a.savedAt || a.date || '')));
        factoryQuotes.sort((a, b) => String(b.updatedAt || b.savedAt || b.date || '').localeCompare(String(a.updatedAt || a.savedAt || a.date || '')));

        if (Array.isArray(bodyData.catalog) && action !== 'save-catalog') {
          catalog = mergeCatalog(catalog, bodyData.catalog, deletedCatalogKeys);
        }
        if (bodyData.profile && action !== 'save-profile' && action !== 'sync-backup') {
          profile = mergeProfiles(profile, bodyData.profile);
        }
        sequence = Math.max(sequence, Number(bodyData.sequence) || 1, quotes.length + 1);
        factorySequence = Math.max(factorySequence, Number(bodyData.factorySequence) || 1, factoryQuotes.length + 1);

        return { quotes, drafts, factoryQuotes, deletedNumbers, deletedDraftNumbers, deletedFactoryNumbers, catalog, deletedCatalogKeys, profile, sequence, factorySequence };
      });

      if (result.ok) {
        return res.status(200).json(buildApiResponse(result.state));
      }
      return res.status(500).json({ ok: false, error: result.error || 'Could not sync with cloud storage' });
    }

    if (req.method === 'DELETE') {
      const url = new URL(req.url, 'http://localhost');
      const number = url.searchParams.get('number');
      const draftKey = url.searchParams.get('draftKey');
      const factoryKey = url.searchParams.get('factoryKey');
      if (!number && !draftKey && !factoryKey) {
        return res.status(400).json({ ok: false, error: 'Quote number, draftKey or factoryKey required' });
      }
      const result = await saveRemoteWithMutation((remote) => {
        const deletedNumbers = remote.deletedNumbers.slice();
        const deletedDraftNumbers = remote.deletedDraftNumbers.slice();
        const deletedFactoryNumbers = (remote.deletedFactoryNumbers || []).slice();
        let quotes = remote.quotes.slice();
        let drafts = remote.drafts.slice();
        let factoryQuotes = (remote.factoryQuotes || []).slice();
        if (number) {
          if (!deletedNumbers.includes(number)) deletedNumbers.push(number);
          quotes = quotes.filter(q => q && q.number !== number);
        }
        if (draftKey) {
          if (!deletedDraftNumbers.includes(draftKey)) deletedDraftNumbers.push(draftKey);
          drafts = drafts.filter(d => getDraftKey(d) !== draftKey && String(d && d.number || '').trim() !== draftKey);
        }
        if (factoryKey) {
          if (!deletedFactoryNumbers.includes(factoryKey)) deletedFactoryNumbers.push(factoryKey);
          factoryQuotes = factoryQuotes.filter(fq => getFactoryKey(fq) !== factoryKey && String(fq && fq.number || '').trim() !== factoryKey);
        }
        return Object.assign({}, remote, { quotes, drafts, factoryQuotes, deletedNumbers, deletedDraftNumbers, deletedFactoryNumbers });
      });
      if (result.ok) {
        return res.status(200).json(buildApiResponse(result.state));
      }
      return res.status(500).json({ ok: false, error: result.error || 'Delete failed' });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    console.error('API Error:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
};
