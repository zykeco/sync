import { html } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';

export interface ConsentViewModel {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  scope: string;
  clientName: string | null;
  error: string | null;
}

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
`;

/**
 * Render the consent screen. All user-controlled values are escaped by the
 * `html` template tag — never inject raw strings into the template.
 */
export function renderConsent(
  vm: ConsentViewModel,
): HtmlEscapedString | Promise<HtmlEscapedString> {
  const errBlock = vm.error ? html`<p class="err">${vm.error}</p>` : html``;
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
            <button type="submit">Authorize</button>
            ${errBlock}
          </form>
        </main>
      </body>
    </html>`;
}
