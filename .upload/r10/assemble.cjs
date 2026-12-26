const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const manifest = JSON.parse(fs.readFileSync('.upload/r10/manifest.json', 'utf8'));
for (const item of manifest) {
  if (item.kind === 'standalone') {
    let src = fs.readFileSync('supabase/functions/_shared/push-pco.js', 'utf8');
    src = src.replace(/^export\s+(async\s+)?function\s+/gm, '$1function ');
    if (/^export\s/m.test(src) || /^import\s/m.test(src)) throw new Error('import/export left');
    const wrapper = `

Deno.serve((req: Request) =>
  handlePushPco(req, {
    fetchImpl: fetch,
    env: {
      SUPABASE_URL: Deno.env.get('SUPABASE_URL') || '',
      SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY') || '',
      SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
      PCO_CLIENT_ID: Deno.env.get('PCO_CLIENT_ID') || '',
      PCO_CLIENT_SECRET: Deno.env.get('PCO_CLIENT_SECRET') || '',
      PCO_API_BASE: Deno.env.get('PCO_API_BASE') || '',
    },
  })
);
`;
    fs.mkdirSync(path.dirname(item.out), { recursive: true });
    fs.writeFileSync(item.out, src + wrapper);
    continue;
  }
  let b64 = '';
  for (const part of item.chunks) b64 += fs.readFileSync(part, 'utf8').trim();
  const buf = zlib.gunzipSync(Buffer.from(b64, 'base64'));
  if (item.kind === 'patch') {
    fs.writeFileSync('/tmp/r10.patch', buf);
    execFileSync('git', ['apply', '--whitespace=nowarn', '/tmp/r10.patch'], { stdio: 'inherit' });
  } else {
    fs.mkdirSync(path.dirname(item.out), { recursive: true });
    fs.writeFileSync(item.out, buf);
  }
}
fs.rmSync('.upload/r10', { recursive: true, force: true });
