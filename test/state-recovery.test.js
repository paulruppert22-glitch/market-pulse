import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function loadStateIn(dir, tag) {
  process.env.DATA_DIR = dir;
  return import(`../server/state.js?${tag}`);
}

test('state recovery backs up corrupt and unknown state files before starting fresh', async (t) => {
  const dirs = [];
  t.after(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  function tempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-pulse-recovery-'));
    dirs.push(dir);
    return dir;
  }

  // Unreadable JSON is copied to state.v1.json before state.json is replaced.
  const corruptDir = tempDir();
  const corruptRaw = '{"version":2,"users":[';
  fs.writeFileSync(path.join(corruptDir, 'state.json'), corruptRaw, 'utf8');
  const corruptState = await loadStateIn(corruptDir, 'corrupt');
  assert.equal(corruptState.getDataDir(), corruptDir);
  assert.equal(fs.readFileSync(path.join(corruptDir, 'state.v1.json'), 'utf8'), corruptRaw);
  const afterCorrupt = JSON.parse(fs.readFileSync(path.join(corruptDir, 'state.json'), 'utf8'));
  assert.equal(afterCorrupt.version, 2);
  assert.deepEqual(afterCorrupt.users, []);

  // An unknown JSON shape is also copied before starting fresh.
  const unknownDir = tempDir();
  fs.writeFileSync(path.join(unknownDir, 'state.json'), JSON.stringify({ hello: 'world' }, null, 2), 'utf8');
  const unknownState = await loadStateIn(unknownDir, 'unknown');
  assert.equal(unknownState.getDataDir(), unknownDir);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(unknownDir, 'state.v1.json'), 'utf8')), {
    hello: 'world',
  });
  const afterUnknown = JSON.parse(fs.readFileSync(path.join(unknownDir, 'state.json'), 'utf8'));
  assert.equal(afterUnknown.version, 2);
  assert.deepEqual(afterUnknown.users, []);

  // If state.v1.json already exists, keep it and save a second recovery copy.
  const thirdDir = tempDir();
  fs.writeFileSync(path.join(thirdDir, 'state.json'), JSON.stringify({ another: true }, null, 2), 'utf8');
  fs.writeFileSync(path.join(thirdDir, 'state.v1.json'), '{"legacy":true}', 'utf8');
  const thirdState = await loadStateIn(thirdDir, 'recovery');
  assert.equal(thirdState.getDataDir(), thirdDir);
  assert.equal(fs.readFileSync(path.join(thirdDir, 'state.v1.json'), 'utf8'), '{"legacy":true}');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(thirdDir, 'state.recovery.json'), 'utf8')), {
    another: true,
  });
});
