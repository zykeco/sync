import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';

import type { ConsentGroupOption } from './scopes.js';

export interface ConsentViewModel {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  scope: string;
  clientName: string | null;
  error: string | null;
  /** The groups the owner can grant, in display order (`consentGroups`). */
  groups: readonly ConsentGroupOption[];
}

const GROUP_LABELS: Record<ConsentGroupOption['id'], string> = {
  scores: 'Scores (Ready Score, Sleep Score, Load)',
  heart: 'Heart (resting heart rate, HRV, VO2max)',
  heart_rate_minute: 'Heart rate per minute',
  sleep: 'Sleep',
  stress: 'Stress',
  activity: 'Activities and steps',
  body: 'Body (measurements, temperature, SpO2)',
  logs: 'Daily Log',
  assessment: 'Weekly Assessment',
};

const STYLE = `
  :root { color-scheme: light dark; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    max-width: 28rem;
    margin: 3rem auto;
    padding: 0 1.5rem;
    line-height: 1.5;
  }
  h1 { font-size: 1.25rem; margin-bottom: 0.5rem; }
  .meta { font-size: 0.875rem; color: #666; margin-bottom: 1.5rem; }
  .meta dt { font-weight: 600; }
  .meta dd { margin: 0 0 0.5rem 0; word-break: break-all; font-family: ui-monospace, monospace; font-size: 0.8125rem; }
  .warn {
    border: 1px solid #d97706;
    background: #fef3c7;
    color: #78350f;
    padding: 0.75rem 1rem;
    border-radius: 0.375rem;
    font-size: 0.875rem;
    margin-bottom: 1.5rem;
  }
  @media (prefers-color-scheme: dark) {
    .warn { background: #422006; color: #fde68a; border-color: #b45309; }
    .meta { color: #aaa; }
  }
  label { display: block; font-weight: 600; margin-bottom: 0.25rem; }
  input[type="password"] {
    width: 100%; padding: 0.5rem 0.625rem; font-size: 1rem;
    border: 1px solid #ccc; border-radius: 0.375rem; box-sizing: border-box;
  }
  button {
    margin-top: 1rem; padding: 0.625rem 1rem;
    background: #2563eb; color: white; border: 0;
    border-radius: 0.375rem; font-size: 1rem; cursor: pointer;
  }
  button:hover { background: #1d4ed8; }
  .err { color: #b91c1c; font-size: 0.875rem; margin-top: 0.5rem; }
  fieldset { border: 0; padding: 0; margin: 1.5rem 0 0 0; }
  legend { font-weight: 600; margin-bottom: 0.5rem; padding: 0; }
  .group { display: flex; gap: 0.5rem; align-items: flex-start; font-weight: 400; margin-bottom: 0.375rem; }
  .group input { margin-top: 0.3rem; }
  .group.off { color: #888; }
  .note { font-size: 0.8125rem; color: #666; margin: 0.5rem 0 0 0; }
  @media (prefers-color-scheme: dark) { .note { color: #aaa; } }
`;

/**
 * Render the consent screen. All user-controlled values are escaped by the
 * `html` template tag — never inject raw strings into the template.
 */
export function renderConsent(
  vm: ConsentViewModel,
): HtmlEscapedString | Promise<HtmlEscapedString> {
  const errBlock = vm.error ? html`<p class="err">${vm.error}</p>` : html``;
  const anyShared = vm.groups.some((g) => g.shared);
  const rows = vm.groups.map(
    (g) => html`
      <label class="group${g.shared ? '' : ' off'}">
        <input
          type="checkbox"
          name="groups"
          value="${g.id}"
          ${g.checked && g.shared ? raw('checked') : ''}
          ${g.shared ? '' : raw('disabled')}
        />
        <span>${GROUP_LABELS[g.id]}${g.shared ? '' : ' (not shared with this server)'}</span>
      </label>
    `,
  );
  const allShared = vm.groups.length > 0 && vm.groups.every((g) => g.shared);
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Authorize MCP access</title>
        <style>
          ${STYLE}
        </style>
      </head>
      <body>
        <main>
          <h1>Authorize MCP access</h1>
          <p class="meta">
            An MCP client is requesting access to your Zyke data. Verify the redirect target before
            continuing.
          </p>
          <dl class="meta">
            <dt>Client</dt>
            <dd>${vm.clientName ?? vm.clientId}</dd>
            <dt>Redirects to</dt>
            <dd>${vm.redirectUri}</dd>
          </dl>
          <p class="warn">
            Only continue if the redirect target above is a domain you trust (e.g.
            <code>https://claude.ai/api/mcp/auth_callback</code>).
          </p>
          <form method="POST" action="/mcp/authorize" autocomplete="off">
            <label for="password">Read secret</label>
            <input id="password" type="password" name="password" autofocus required />
            <input type="hidden" name="client_id" value="${vm.clientId}" />
            <input type="hidden" name="redirect_uri" value="${vm.redirectUri}" />
            <input type="hidden" name="state" value="${vm.state}" />
            <input type="hidden" name="code_challenge" value="${vm.codeChallenge}" />
            <input type="hidden" name="code_challenge_method" value="${vm.codeChallengeMethod}" />
            <input type="hidden" name="scope" value="${vm.scope}" />
            <fieldset>
              <legend>What this client may read</legend>
              ${rows}
              <p class="note">
                Always included: your units, time zones and profile settings, which a client needs
                to read any of your data correctly.
              </p>
              ${vm.groups.some((g) => !g.shared)
                ? html`<p class="note">
                    Groups you do not share with this server are not stored on it, so no client can
                    read them. You choose what you share in the Zyke app.
                  </p>`
                : ''}
              ${allShared
                ? html`<p class="note">
                    With every group checked, this client may also read groups that Zyke adds later.
                    Uncheck one to allow exactly the groups you checked.
                  </p>`
                : ''}
            </fieldset>
            ${anyShared
              ? html`<button type="submit">Authorize</button>`
              : html`<p class="err">
                  You do not share any of these groups with this server, so there is nothing a
                  client could read. Choose what you share in the Zyke app.
                </p>`}
            ${errBlock}
          </form>
        </main>
      </body>
    </html>`;
}
