/* Evidence signer (plan §12): SHA-256 hash chain over every record, chain head signed on-device.
 * Ed25519 where the browser supports it, ECDSA P-256 otherwise. */
(function (root) {
  const enc = new TextEncoder();
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

  // stable key order so the same record always hashes the same
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return JSON.stringify(v);
  }
  async function sha256(str) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(str))); }

  async function chain(records) {
    let prev = '0'.repeat(64);
    const out = [];
    for (const rec of records) {
      const hash = await sha256(prev + canon(rec));
      out.push({ record: rec, prev, hash });
      prev = hash;
    }
    return out;
  }

  async function keypair() {
    try {
      const k = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
      return { k, alg: 'Ed25519', params: { name: 'Ed25519' } };
    } catch {
      const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      return { k, alg: 'ECDSA-P256-SHA256', params: { name: 'ECDSA', hash: 'SHA-256' } };
    }
  }

  async function build(records) {
    if (!root.crypto || !crypto.subtle) throw new Error('Signing needs a secure context (https or localhost).');
    const links = await chain(records);
    const head = links[links.length - 1].hash;
    const { k, alg, params } = await keypair();
    const sig = await crypto.subtle.sign(params, k.privateKey, enc.encode(head));
    const spki = await crypto.subtle.exportKey('spki', k.publicKey);
    return {
      format: 'nopeek-evidence/1',
      createdAt: new Date().toISOString(),
      chain: links,
      head,
      signature: { alg, value: b64(sig), publicKeySpki: b64(spki), fingerprint: (await sha256(b64(spki))).slice(0, 16) },
    };
  }

  // Recompute every hash, then check the signature on the head. Returns the first broken index if any.
  async function verify(pack) {
    let prev = '0'.repeat(64);
    for (let i = 0; i < pack.chain.length; i++) {
      const l = pack.chain[i];
      const h = await sha256(prev + canon(l.record));
      if (l.prev !== prev || h !== l.hash) return { ok: false, brokenAt: i, reason: 'hash mismatch at record ' + (i + 1) };
      prev = h;
    }
    if (prev !== pack.head) return { ok: false, brokenAt: pack.chain.length - 1, reason: 'head mismatch' };
    const s = pack.signature;
    const params = s.alg === 'Ed25519' ? { name: 'Ed25519' } : { name: 'ECDSA', namedCurve: 'P-256' };
    const key = await crypto.subtle.importKey('spki', unb64(s.publicKeySpki), params, false, ['verify']);
    const vparams = s.alg === 'Ed25519' ? { name: 'Ed25519' } : { name: 'ECDSA', hash: 'SHA-256' };
    const ok = await crypto.subtle.verify(vparams, key, unb64(s.value), enc.encode(pack.head));
    return ok ? { ok: true } : { ok: false, brokenAt: -1, reason: 'bad signature' };
  }

  root.Evidence = { build, verify, sha256, canon };
})(window);
