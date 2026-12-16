import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const root = new URL('..', import.meta.url);
const template = readFileSync(new URL('template.yaml', root), 'utf8');
const deploy = readFileSync(new URL('deploy.sh', root), 'utf8');

test('deploy.sh refuses to run without --apply and lists the cap and alert steps', () => {
  const run = spawnSync('bash', [new URL('deploy.sh', root).pathname], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /Refusing to deploy without --apply/);
  assert.match(run.stdout, /cap of 5 simultaneous calls/);
  assert.match(run.stdout, /cost alert if --alert-email is given/);
});

test('the cap defaults to 5 and the alert email never has a default', () => {
  assert.match(deploy, /^CAP=5$/m);
  assert.match(deploy, /^ALERT_EMAIL=''$/m);
  assert.match(template, /AlertEmail:\n\s+Type: String\n\s+Default: ''/);
});

test('the template adds the cost alert only when an email is given', () => {
  assert.match(template, /HasAlert: !Not \[!Equals \[!Ref AlertEmail, ''\]\]/);
  assert.match(template, /CostAlert:\n\s+Type: AWS::Budgets::Budget\n\s+Condition: HasAlert/);
  assert.match(template, /NotificationType: ACTUAL[\s\S]*NotificationType: FORECASTED/);
});

test('no email address is committed in the deploy files', () => {
  const emails = (text) => (text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) || []).filter((e) => e !== 'you@example.com');
  assert.deepEqual(emails(template), []);
  assert.deepEqual(emails(deploy), []);
});
