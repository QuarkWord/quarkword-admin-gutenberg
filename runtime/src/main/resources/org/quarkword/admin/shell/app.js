// SPDX-License-Identifier: GPL-2.0-or-later
// The shell page's entry: settings, sign-in, then the screen the address names. Screens change by real navigations
// between the admin folder's files (edit.php, upload.php); the address bar is only ever rewritten to a file of the
// same folder, so the page's relative URLs keep resolving the same way.

import { loadConfig } from "./config.js";
import { createAuth } from "./auth.js";
import { createApi } from "./api.js";
import { rememberType, route } from "./router.js";
import { renderSignIn } from "./screens/signin.js";
import { h, renderList } from "./screens/lists.js";
import { clearNotices, notice } from "./screens/notices.js";
import { renderImport } from "./screens/import.js";

const main = document.getElementById("qw-main");
const header = document.querySelector("#quarkword-admin > header");

/** The screens the server answers with the editor page, never with this one. */
const EDITOR_SCREENS = new Set(["edit", "revision"]);

/** The longest the sign-out waits for the preview sessions to close (milliseconds). */
const CLOSE_PREVIEWS_WITHIN = 5000;

/**
 * Logs out as WordPress does, which ends the user's previews with the login: first closes the user's preview sessions
 * on the site (best effort: a failure or a slow answer never keeps the user signed in), then signs out.
 */
async function logOut(api, auth) {
  const closing = api.fetchJson("quarkword/v1/preview/session", { method: "DELETE" }).catch((failure) => {
    console.warn("QuarkWord admin: the preview sessions could not be closed.", failure);
  });
  await Promise.race([closing, new Promise((resolve) => setTimeout(resolve, CLOSE_PREVIEWS_WITHIN))]);
  await auth.signOut();
}

/** Creates a draft of `type` and opens it in the editor. */
async function createDraft(api, config, type) {
  try {
    const draft = await api.fetchJson("quarkword/v1/drafts", { method: "POST", body: { type } });
    rememberType(draft.id, draft.type);
    location.replace(`${config.adminUrl}post.php?post=${draft.id}&action=edit`);
  } catch (failure) {
    notice(failure.message, { error: true });
  }
}

/**
 * The signed-in user's capabilities on this site, as the REST API's `users/me` tells them in the edit context; an
 * empty object when they cannot be read. Read once per page load: they only decide which menu entries are shown, the
 * REST API still refuses what the user may not do.
 */
async function loadCapabilities(api) {
  try {
    const me = await api.fetchJson("wp/v2/users/me?context=edit&_fields=capabilities");
    return me && me.capabilities && typeof me.capabilities === "object" ? me.capabilities : {};
  } catch (failure) {
    return {};
  }
}

/** The Tools menu with its Import entry, for a user who may import (`import`). */
function toolsMenu(screen) {
  return h(
    "li",
    { class: "qw-menu-group" },
    h("span", { class: "qw-menu-label", id: "qw-menu-tools" }, "Tools"),
    h(
      "ul",
      { "aria-labelledby": "qw-menu-tools" },
      h("li", {}, h("a", { href: "import.php", "aria-current": screen === "import" ? "page" : null }, "Import")),
    ),
  );
}

function renderHeader(auth, api, screen, capabilities) {
  const user = auth.user();
  const name = user && user.profile ? user.profile.name || user.profile.preferred_username : "";
  const menu = h(
    "ul",
    {},
    h("li", {}, h("a", { href: "edit.php" }, "All Posts")),
    h("li", {}, h("a", { href: "edit.php?post_type=page" }, "All Pages")),
    h("li", {}, h("a", { href: "upload.php" }, "Media Library")),
  );
  capabilities.then((caps) => {
    if (caps.import === true) {
      menu.append(toolsMenu(screen));
    }
  });
  header.replaceChildren(
    h("a", { class: "screen-reader-text qw-skip", href: "#qw-main" }, "Skip to main content"),
    h("nav", { "aria-label": "Main menu" }, menu),
    h(
      "div",
      { class: "qw-account" },
      name ? h("span", {}, name) : null,
      " ",
      h("button", { type: "button", class: "button-link", onclick: () => logOut(api, auth) }, "Log Out"),
    ),
  );
}

function showSignIn(auth) {
  header.replaceChildren();
  clearNotices();
  renderSignIn(main, auth).focus();
}

async function start() {
  let config;
  try {
    config = await loadConfig();
  } catch (failure) {
    main.replaceChildren(h("div", { class: "qw-error" }, h("p", {}, failure.message)));
    throw failure;
  }
  const auth = createAuth(config);
  const api = createApi(config, auth);
  Object.assign(window.quarkwordAdmin, { config, auth, api, version: config.wordpress });

  await auth.completeSignIn();
  const where = route(location);
  if (EDITOR_SCREENS.has(where.screen)) {
    // back from the sign-in server to an editor address: load the editor page there
    location.reload();
    return;
  }
  if (!auth.user()) {
    showSignIn(auth);
    return;
  }
  if (where.screen === "new") {
    await createDraft(api, config, where.params.post_type);
    return;
  }
  const capabilities = loadCapabilities(api);
  window.quarkwordAdmin.capabilities = capabilities;
  renderHeader(auth, api, where.screen, capabilities);
  const ctx = {
    api,
    main,
    signedOut: () => showSignIn(auth),
    createDraft: (type) => createDraft(api, config, type),
  };
  if (where.screen === "notFound") {
    const title = h("h1", { tabindex: "-1" }, "Not Found");
    main.replaceChildren(title, h("div", { class: "qw-error" }, h("p", {}, "This admin page does not exist.")));
    title.focus();
    return;
  }
  if (where.screen === "import") {
    await renderImport(ctx);
    return;
  }
  await renderList(where.screen, where.params, ctx);
}

window.quarkwordAdmin = { ready: null };
window.quarkwordAdmin.ready = start();
