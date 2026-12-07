// SPDX-License-Identifier: GPL-2.0-or-later
// Tools → Import (import.php): the WordPress importer's screen on the REST API's import routes. The export, an optional
// users CSV and the options are uploaded; the import then runs on the server while this screen asks for it every two
// seconds, showing its phase and counts with a Cancel button, and at the end the report: what was imported and left
// out, the problems with their line and column, and what became of each author. The server maps the authors itself:
// there is no per-author form. A running import is found again after a reload. Every text the export or the server
// chose (problem messages, logins, codes, kinds) is shown as text, never as HTML.

import { RestError } from "../api.js";
import { failed, h } from "./lists.js";
import { clearNotices, notice } from "./notices.js";

const HEADING = "Import WordPress";

/** The texts for an export too large to upload, and the way to import it anyway. */
const SIZE_HINT = "An upload may be as large as this site accepts for one request.";
const TOO_LARGE = "The file is larger than this site accepts for an upload.";
const BROKE_OFF = "The upload broke off before the site answered; the file may be larger than the site accepts.";
const SERVER_PATH =
  "An administrator can import a larger export from a file on the server: placed in a directory that" +
  " quarkword.import.allowed-directories lists, and named with the path option of the import REST route." +
  " On a network, only a network administrator may import from a file on the server.";

/** How often a running import is asked for (milliseconds). */
const POLL_EVERY = 2000;

/** The states of an import that has not ended. */
const ACTIVE = new Set(["queued", "running"]);

/** The phases of an import, in the order they run. */
const PHASES = [
  ["authors", "Authors"],
  ["terms", "Categories, tags and terms"],
  ["items", "Posts, pages and attachments"],
  ["fixups", "Parents, featured images and links"],
  ["recount", "Recounting terms"],
  ["report", "Report"],
];

/** The options of an upload, with the server's defaults. */
const OPTIONS = [
  ["fetch_attachments", "Download and import file attachments", true],
  ["rewrite_urls", "Rewrite URLs to the new site", true],
  ["preserve_ids", "Keep the IDs of posts when they are free", true],
];

const COUNT_LABELS = {
  authors_created: "Users created",
  authors_matched: "Authors matched to existing users",
  authors_mapped: "Authors mapped by an earlier import",
  authors_unmapped: "Authors whose content went to the default author",
  authors_over_limit: "Authors over the limit",
  terms_created: "Terms created",
  terms_reused: "Existing terms used",
  terms_mapped: "Terms imported earlier",
  terms_failed: "Terms that failed",
  posts_created: "Posts, pages and other items created",
  posts_existing: "Items that already existed",
  posts_mapped: "Items imported earlier",
  posts_failed: "Items that failed",
  attachments_created: "Attachments created",
  attachments_without_file: "Attachments created without their file",
  post_parents_set: "Parents set",
  term_parents_set: "Term parents set",
  featured_images_set: "Featured images set",
  posts_rewritten: "Items whose links were rewritten",
  terms_recounted: "Terms recounted",
};

const SKIPPED_LABELS = {
  nav_menu: "Navigation menus",
  nav_menu_item: "Menu items",
  revision: "Revisions",
  wp_global_styles: "Global styles",
  duplicate_id: "Items with an ID the export already used",
  auto_draft: "Auto-drafts",
  attachments: "Attachments",
  comments: "Comments",
  terms_over_limit: "Terms over an item's limit",
};

/** An author's `outcome`, as the report says it. */
const OUTCOMES = {
  created: "User created",
  matched: "Matched to an existing user",
  creating: "User being created",
  unfinished: "The import stopped while creating the user",
  default_author: "Content given to the default author",
};

function heading() {
  return h("h1", { tabindex: "-1" }, HEADING);
}

/** What a count or a left-out kind is called; a kind the screen does not know is shown as the server named it. */
function countLabel(key) {
  return Object.prototype.hasOwnProperty.call(COUNT_LABELS, key) ? COUNT_LABELS[key] : key;
}

function skippedLabel(key) {
  if (Object.prototype.hasOwnProperty.call(SKIPPED_LABELS, key)) {
    return SKIPPED_LABELS[key];
  }
  for (const [prefix, noun] of [
    ["unknown_type:", "Items of the unknown post type"],
    ["unknown_taxonomy:", "Terms of the unknown taxonomy"],
  ]) {
    if (key.startsWith(prefix)) {
      const name = key.slice(prefix.length);
      return name === "(others)" ? `${noun}s not named here` : `${noun} “${name}”`;
    }
  }
  return key;
}

/** A table of named numbers, or null when there are none. */
function numbers(caption, values, label) {
  const entries = Object.entries(values || {});
  if (!entries.length) {
    return null;
  }
  return h(
    "table",
    { class: "wp-list-table widefat qw-import-table" },
    h("caption", { class: "screen-reader-text" }, caption),
    h(
      "tbody",
      {},
      entries.map(([key, count]) => h("tr", {}, h("th", { scope: "row" }, label(key)), h("td", {}, count))),
    ),
  );
}

/**
 * Shows the import screen in `ctx.main`: the screen of the site's running import when there is one (after a reload),
 * else the upload form; `message` an error notice to show once it is rendered.
 *
 * @param {{api: object, main: HTMLElement, signedOut: Function}} ctx
 */
export async function renderImport(ctx, message) {
  ctx.main.setAttribute("aria-busy", "true");
  try {
    let jobs;
    try {
      // the newest import: a site has at most one that has not ended, and no newer one can start beside it
      jobs = await ctx.api.fetchJson("quarkword/v1/imports?per_page=1");
    } catch (failure) {
      if (failure.code === "rest_no_route") {
        const title = heading();
        const text = h("p", {}, "The import module is not installed.");
        ctx.main.replaceChildren(title, h("div", { class: "qw-error" }, text));
        clearNotices();
        title.focus();
        return;
      }
      failed(failure, HEADING, ctx);
      return;
    }
    clearNotices();
    if (message) {
      notice(message, { error: true });
    }
    const running = Array.isArray(jobs) ? jobs.find((job) => job && ACTIVE.has(job.status)) : undefined;
    if (running) {
      follow(running, ctx);
    } else {
      showForm(ctx);
    }
  } finally {
    ctx.main.setAttribute("aria-busy", "false");
  }
}

function showForm(ctx) {
  const title = heading();
  const file = h("input", {
    type: "file",
    id: "qw-import-file",
    name: "file",
    required: true,
    "aria-describedby": "qw-import-file-hint",
  });
  const users = h("input", { type: "file", id: "qw-import-users", name: "users_csv", accept: ".csv,text/csv" });
  const boxes = OPTIONS.map(([name, label, checked]) => [
    name,
    h("input", { type: "checkbox", id: `qw-import-${name}`, name, checked }),
    label,
  ]);
  const submit = h("button", { type: "submit", class: "button button-primary" }, "Upload file and import");
  const form = h(
    "form",
    {
      class: "qw-import-form",
      onsubmit: async (event) => {
        event.preventDefault();
        if (!file.files.length) {
          return;
        }
        const body = new FormData();
        body.append("file", file.files[0]);
        if (users.files.length) {
          body.append("users_csv", users.files[0]);
        }
        for (const [name, box] of boxes) {
          body.append(name, box.checked ? "true" : "false");
        }
        submit.disabled = true;
        form.setAttribute("aria-busy", "true");
        let job;
        try {
          job = await ctx.api.fetchJson("quarkword/v1/imports", { method: "POST", body });
        } catch (refused) {
          submit.disabled = false;
          form.setAttribute("aria-busy", "false");
          if (refused.status === 401) {
            ctx.signedOut();
          } else if (refused.status === 413 || refused.code === "quarkword_import_too_large") {
            notice(`${TOO_LARGE} ${SERVER_PATH}`, { error: true });
          } else if (!(refused instanceof RestError)) {
            // no answer at all: the connection broke off, as it may when a server refuses a large body
            notice(`${BROKE_OFF} ${SERVER_PATH}`, { error: true });
          } else if (refused.code === "quarkword_import_running") {
            // another import of this site runs: show it
            await renderImport(ctx, refused.message);
          } else {
            notice(refused.message, { error: true });
          }
          return;
        }
        clearNotices();
        follow(job, ctx);
      },
    },
    h(
      "p",
      {},
      "Howdy! Upload your WordPress eXtended RSS (WXR) file and we’ll import the posts, pages, comments, custom" +
        " fields, categories, and tags into this site.",
    ),
    h("p", {}, "Choose a WXR (.xml) file to upload, then click Upload file and import."),
    h(
      "p",
      {},
      h("label", { for: file.id }, "Choose a file from your computer:"),
      " ",
      file,
      h("span", { class: "qw-import-hint", id: "qw-import-file-hint" }, `${SIZE_HINT} ${SERVER_PATH}`),
    ),
    h(
      "p",
      {},
      h("label", { for: users.id }, "Users CSV with password hashes (optional):"),
      " ",
      users,
      h(
        "span",
        { class: "qw-import-hint" },
        "The columns user_login and user_pass, as wp user list --fields=ID,user_login,user_email,user_pass" +
          " --format=csv writes them. Only users the import creates get a password from it.",
      ),
    ),
    h(
      "fieldset",
      {},
      h("legend", {}, "Options"),
      boxes.map(([, box, label]) => h("p", {}, box, " ", h("label", { for: box.id }, label))),
    ),
    h(
      "p",
      { class: "qw-import-hint" },
      "Authors are matched to existing users by login or e-mail address, or created; the report says what" +
        " became of each.",
    ),
    h("p", {}, submit),
  );
  ctx.main.replaceChildren(h("div", { class: "qw-title" }, title), form);
  title.focus();
}

/** The longest wait between two questions while the server cannot be reached (milliseconds). */
const RETRY_AT_MOST = 30000;

/** Sets an element's text only when it changes, so that a live region speaks only news. */
function setText(element, text) {
  if (element.textContent !== text) {
    element.textContent = text;
  }
}

/**
 * Follows a job: asks for it every two seconds until it has ended, showing its progress, then its report. While the
 * server cannot be reached or answers with a server error, it asks again after 2, 4, 8… seconds (at most 30), with one
 * notice; the first answer brings it back to every two seconds. A refusal (401, 403, 404) ends it. Leaving the page
 * pauses it; coming back to the page from the browser's history resumes it.
 */
function follow(job, ctx) {
  const url = `quarkword/v1/imports/${encodeURIComponent(job.id)}`;
  let timer = null;
  let stopped = false;
  let paused = false;
  let asking = false;
  let failures = 0;
  let trouble = null;
  // a question asked before a cancel may answer after it: its answer is older than the cancel's and is not shown
  let cancels = 0;

  const schedule = (delay) => {
    clearTimeout(timer);
    timer = setTimeout(ask, delay);
  };
  const pause = () => {
    paused = true;
    clearTimeout(timer);
  };
  const resume = (event) => {
    if (event.persisted && !stopped) {
      paused = false;
      ask();
    }
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener("pagehide", pause);
    window.removeEventListener("pageshow", resume);
    if (trouble) {
      trouble.remove();
      trouble = null;
    }
  };
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", resume);

  const show = (current) => {
    clearTimeout(timer);
    if (!ACTIVE.has(current.status)) {
      stop();
      showReport(current, ctx);
      return;
    }
    view.update(current);
    schedule(POLL_EVERY);
  };

  const refused = (failure) => {
    if (failure.status === 401) {
      stop();
      ctx.signedOut();
      return true;
    }
    if (failure.status === 403 || failure.status === 404) {
      stop();
      failed(failure, HEADING, ctx);
      return true;
    }
    return false;
  };

  /** One notice while the import cannot be read, kept up to date; the next question comes after `delay`. */
  const unreachable = (failure, delay) => {
    const seconds = Math.round(delay / 1000);
    const text =
      `The import’s progress could not be read (${failure.message}). It goes on on the server; this page asks` +
      ` again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
    if (trouble && trouble.isConnected) {
      setText(trouble.querySelector("p").firstChild, text);
      return;
    }
    trouble = notice(text, { error: true, action: { label: "Try again", onClick: ask } });
  };

  async function ask() {
    if (stopped || paused || asking) {
      return;
    }
    asking = true;
    const asked = cancels;
    let current;
    try {
      current = await ctx.api.fetchJson(url);
    } catch (failure) {
      if (!stopped && !refused(failure)) {
        failures += 1;
        const delay = Math.min(POLL_EVERY * 2 ** (failures - 1), RETRY_AT_MOST);
        unreachable(failure, delay);
        if (!paused) {
          schedule(delay);
        }
      }
      return;
    } finally {
      asking = false;
    }
    if (stopped) {
      return;
    }
    failures = 0;
    if (trouble) {
      trouble.remove();
      trouble = null;
    }
    if (asked !== cancels) {
      // asked before the cancel: the cancel's answer is newer
      if (!paused) {
        schedule(POLL_EVERY);
      }
      return;
    }
    if (paused) {
      return;
    }
    show(current);
  }

  const cancel = async () => {
    view.cancel.disabled = true;
    cancels += 1;
    let current;
    try {
      current = await ctx.api.fetchJson(url, { method: "DELETE" });
    } catch (failure) {
      view.cancel.disabled = false;
      if (!refused(failure)) {
        notice(failure.message, { error: true });
      }
      return;
    }
    if (!stopped) {
      show(current);
    }
  };

  const view = progressView(ctx, cancel);
  show(job);
}

function progressView(ctx, onCancel) {
  const title = heading();
  const state = h("p", { class: "qw-import-state", "aria-live": "polite", id: "qw-import-state" });
  const bar = h("progress", {
    class: "qw-import-bar",
    max: PHASES.length,
    value: 0,
    "aria-labelledby": state.id,
  });
  const detail = h("p", { class: "qw-import-detail" });
  const counts = h("div", { class: "qw-import-counts" });
  const cancel = h("button", { type: "button", class: "button", onclick: onCancel }, "Cancel import");
  const actions = h("p", {}, cancel);
  ctx.main.replaceChildren(h("div", { class: "qw-title" }, title), state, bar, detail, counts, actions);
  title.focus();
  return {
    cancel,
    update(job) {
      const index = Math.max(0, PHASES.findIndex(([phase]) => phase === job.phase));
      if (job.cancel_requested) {
        setText(state, "Cancelling the import…");
      } else if (job.status === "queued") {
        setText(state, "Waiting for the import to start…");
      } else {
        setText(state, `Importing: step ${index + 1} of ${PHASES.length}, ${PHASES[index][1]}.`);
      }
      bar.value = job.status === "queued" ? 0 : index;
      const progress = job.progress || {};
      setText(
        detail,
        job.phase === "items" && progress.total > 0
          ? `${Math.min(progress.done, progress.total)} of ${progress.total} items read.`
          : "",
      );
      counts.replaceChildren(numbers("Imported so far", job.counts, countLabel) || "");
      cancel.disabled = !!job.cancel_requested;
    },
  };
}

/** Where in the export a problem is, when it has a place. */
function place(problem) {
  if (!(problem.line > 0)) {
    return "";
  }
  return problem.column > 0 ? `Line ${problem.line}, column ${problem.column}: ` : `Line ${problem.line}: `;
}

function outcomeText(author) {
  return Object.prototype.hasOwnProperty.call(OUTCOMES, author.outcome) ? OUTCOMES[author.outcome] : author.outcome;
}

function passwordText(author) {
  if (author.password_imported) {
    return "Imported from the users CSV";
  }
  return author.outcome === "matched" ? "Not imported: an existing user keeps theirs" : "Not imported";
}

function showReport(job, ctx) {
  const title = heading();
  const authors = Array.isArray(job.authors) ? job.authors : [];
  const problems = Array.isArray(job.problems) ? job.problems : [];
  const outcome = [];
  if (job.status === "done") {
    outcome.push(h("p", { class: "qw-import-done" }, "All done. ", h("a", { href: "./" }, "Have fun!")));
    // WordPress's closing line, which its importer prints after every import that reached its end
    outcome.push(h("p", {}, "Remember to update the passwords and roles of imported users."));
  } else if (job.status === "cancelled") {
    outcome.push(
      h(
        "div",
        { class: "qw-error" },
        h("p", {}, "The import was cancelled. What it imported before it stopped stays on the site."),
      ),
    );
  } else {
    outcome.push(h("div", { class: "qw-error" }, h("p", {}, "The import failed. See the problems below.")));
  }

  const sections = [];
  sections.push(h("h2", {}, "Imported"));
  sections.push(numbers("Imported", job.counts, countLabel) || h("p", {}, "Nothing was imported."));
  const skipped = numbers("Left out", job.skipped, skippedLabel);
  if (skipped) {
    sections.push(h("h2", {}, "Left out"), skipped);
  }
  if (authors.length) {
    sections.push(
      h("h2", {}, "Authors"),
      h(
        "table",
        { class: "wp-list-table widefat qw-import-authors" },
        h("caption", { class: "screen-reader-text" }, "Authors"),
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { scope: "col" }, "Author"),
            h("th", { scope: "col" }, "What happened"),
            h("th", { scope: "col" }, "User ID"),
            h("th", { scope: "col" }, "Password"),
          ),
        ),
        h(
          "tbody",
          {},
          authors.map((author) =>
            h(
              "tr",
              {},
              h("th", { scope: "row" }, author.login),
              h("td", {}, outcomeText(author)),
              h("td", {}, author.user === null || author.user === undefined ? "" : author.user),
              h("td", {}, passwordText(author)),
            ),
          ),
        ),
      ),
    );
  }
  if (problems.length) {
    sections.push(
      h("h2", {}, "Problems"),
      h(
        "ol",
        { class: "qw-import-problems" },
        problems.map((problem) =>
          h("li", {}, place(problem), problem.message, " ", h("code", { class: "qw-import-code" }, problem.code)),
        ),
      ),
    );
  }
  const again = h(
    "button",
    {
      type: "button",
      class: "button",
      onclick: () => {
        clearNotices();
        showForm(ctx);
      },
    },
    "Import another file",
  );
  ctx.main.replaceChildren(h("div", { class: "qw-title" }, title), ...outcome, ...sections, h("p", {}, again));
  title.focus();
}
