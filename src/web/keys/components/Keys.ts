import { Clock, Effect, Layer, Option, Redacted, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Subscription, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import type { ApiKeyInfo } from "../../../domain/ApiKey.ts";
import { isFinished, type Job } from "../../../domain/Job.ts";
import { ListJobs } from "../../downloads/queries/ListJobs.ts";
import { JobsApi } from "../../downloads/services/JobsApi.ts";
import { button } from "../../../ui/IconButton.ts";
import { CopyButton } from "../../shared/CopyButton.ts";
import { plural } from "../../downloads/list.ts";
import { formatDateTime, formatRelative } from "../../shared/format.ts";
import { menu } from "../../shared/Menu.ts";
import { dialogTitle, failure, waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import {
  DIALOG,
  ERROR,
  FAILURE,
  HINT,
  INPUT,
  LABEL,
  SUCCESS,
  WARNING,
} from "../../shared/styles.ts";
import { panel, statusBar, topBar, viewHeader } from "../../shell/Panel.ts";
import { icon } from "../../../ui/icons.ts";
import { ListKeys } from "../queries/ListKeys.ts";
import { KeysApi } from "../services/KeysApi.ts";

const Secret = Schema.Redacted(Schema.String);

/** The server's rule for key names, checked here first so mistakes show at once. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Rules of the new key form. */
export const KeyValidation = Validation.make(
  {
    name: {
      required: "Enter a name, such as laptop",
      rules: [
        [(name) => name.trim().length <= 64, "At most 64 characters"],
        [
          (name) => NAME.test(name.trim()),
          "Use letters, digits, dots, dashes or underscores, starting with a letter or digit",
        ],
      ],
    },
  },
  { mode: "onBlur" },
);

/**
 * Jobs added by a key that have not finished, so revoking it warns that they
 * keep running. Matched by id: a reused name is another key.
 */
export const unfinishedBy = (key: ApiKeyInfo, jobs: ReadonlyArray<Job>): number =>
  jobs.filter((job) => job.createdByKeyId === key.id && !isFinished(job.state)).length;

/** Facts the keys page reacts to. */
export const KeysMessage = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  LeftName: {},
  SubmittedNewKey: {},
  SucceededCreateKey: { name: Schema.String, secret: Secret },
  FailedCreateKey: { status: Schema.Finite, reason: Schema.String },
  ClosedSecretDialog: {},
  ClickedRevoke: { name: Schema.String },
  ClosedRevokeDialog: {},
  ConfirmedRevoke: {},
  SucceededRevokeKey: { name: Schema.String },
  FailedRevokeKey: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  Ticked: { now: Schema.Finite },
  ClickedNewKey: {},
  ClosedNewKeyDialog: {},
  ToggledMenu: { name: Schema.String, open: Schema.Boolean },
  ClickedOpenNavigation: {},
});

/** What the page tells its parent. */
export const KeysEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** Makes a key. Its secret comes back once, in the message only. */
export class CreateKey extends Command.Service<CreateKey>()("keys/CreateKey", {
  args: { name: Schema.String },
  success: KeysMessage,
  invalidates: () => [ListKeys],
}) {
  /** Runs through {@link KeysApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* KeysApi;
      return ({ name }) =>
        api.create(name).pipe(
          Effect.match({
            onSuccess: ({ key, secret }) =>
              KeysMessage.SucceededCreateKey({ name: key.name, secret: Redacted.make(secret) }),
            onFailure: ({ status, reason }) => KeysMessage.FailedCreateKey({ status, reason }),
          }),
        );
    }),
  );
}

/** Revokes a key. Its jobs keep running. */
export class RevokeKey extends Command.Service<RevokeKey>()("keys/RevokeKey", {
  args: { name: Schema.String },
  success: KeysMessage,
  invalidates: () => [ListKeys],
}) {
  /** Runs through {@link KeysApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* KeysApi;
      return ({ name }) =>
        api.revoke(name).pipe(
          Effect.match({
            onSuccess: (key) => KeysMessage.SucceededRevokeKey({ name: key.name }),
            onFailure: ({ status, reason }) => KeysMessage.FailedRevokeKey({ status, reason }),
          }),
        );
    }),
  );
}

const Notice = UiSchema.TaggedEnum({
  Idle: {},
  Done: { text: Schema.String },
  Refused: { reason: Schema.String },
});

const Model = Schema.Struct({
  form: KeyValidation.State,
  /** The new key dialog is open. */
  naming: Schema.Boolean,
  /** The key whose row menu is open. */
  menuFor: Schema.NullOr(Schema.String),
  creating: Schema.Boolean,
  /** A new key, until its dialog is closed: the only time its secret is shown. */
  created: Schema.NullOr(Schema.Struct({ name: Schema.String, secret: Secret })),
  revoking: Schema.NullOr(Schema.String),
  notice: Notice,
  now: Schema.Finite,
});

/** Root of the new key form, to focus its field when invalid. */
const KeyFormRef = Html.ref("KeyForm", "form");

const blank = KeyValidation.init({ name: "" });

/**
 * What Back and forward bring back: the typed name, and nothing in flight or
 * on screen for a moment. A saved `creating` would wait for a request that is
 * not running, and a dialog must not reopen on its own, least of all the one
 * with a secret that is gone with the page.
 */
export const restoreKeys = (model: typeof Model.Type): typeof Model.Type => ({
  ...model,
  naming: false,
  menuFor: null,
  creating: false,
  created: null,
  revoking: null,
  notice: Notice.Idle(),
});

type H = Html.H<typeof KeysMessage.Type>;

/** A relative time with the full date as its tooltip, or `Never`. */
const when = (h: H, iso: string | null, now: number) =>
  iso === null
    ? h.span.class(HINT).children("Never")
    : h.time
        .attrs({ datetime: iso, title: formatDateTime(iso) })
        .children(formatRelative(iso, now));

/** The new key dialog: a name, and the server's refusal if any. */
const newKeyDialog = (h: H, model: typeof Model.Type) => {
  const field = KeyValidation.validate(model.form).fields.name;
  return h.dialog
    .class(DIALOG)
    .attrs({ "aria-labelledby": h.id("new-title"), "aria-describedby": h.id("new-note") })
    .modal(model.naming)
    .on("cancel", KeysMessage.ClosedNewKeyDialog())
    .on("close", KeysMessage.ClosedNewKeyDialog())
    .children(
      dialogTitle(h, h.id("new-title"), "New key", KeysMessage.ClosedNewKeyDialog()),
      h.p
        .class(`mt-1 ${HINT}`)
        .attr("id", h.id("new-note"))
        .children(
          "One key per browser or script, so each can be revoked alone. Name it after where it is used.",
        ),
      h.form
        .ref(KeyFormRef)
        .class("mt-4 space-y-4")
        .attrs({ novalidate: "", "aria-labelledby": h.id("new-title") })
        .on("submit", KeysMessage.SubmittedNewKey())
        .children(
          h.div.class("space-y-1.5").children(
            h.label.class(LABEL).attr("for", h.id("name")).children("Name"),
            h.input
              .class(`${INPUT} font-mono`)
              .attrs({
                id: h.id("name"),
                name: "name",
                type: "text",
                required: "",
                maxlength: "64",
                autocomplete: "off",
                autocapitalize: "none",
                autocorrect: "off",
                enterkeyhint: "done",
                autofocus: "",
                spellcheck: "false",
                placeholder: "laptop",
                readonly: model.creating ? "" : undefined,
                "aria-invalid": field._tag === "Invalid" ? "true" : undefined,
                "aria-describedby": `${h.id("name-hint")} ${h.id("name-error")}`,
              })
              .value(field.value)
              .on("input", ({ value }) => KeysMessage.ChangedName({ value }))
              .on("blur", KeysMessage.LeftName()),
            h.p
              .class(`text-xs ${HINT}`)
              .attr("id", h.id("name-hint"))
              .children("Up to 64 letters, digits, dots, dashes or underscores."),
            h.p
              .class(ERROR)
              .attr("id", h.id("name-error"))
              .children(field._tag === "Invalid" ? field.errors[0] : null),
          ),
          // Always in the dialog, so screen readers hear a refusal as it appears.
          h.div
            .attr("role", "status")
            .children(
              model.notice._tag === "Refused"
                ? h.p.class(FAILURE).children(model.notice.reason)
                : null,
            ),
          h.div.class("sheet-actions flex flex-wrap justify-end gap-2 pt-2").children(
            button(h, {
              kind: "text",
              label: "Cancel",
              onClick: KeysMessage.ClosedNewKeyDialog(),
            }),
            button(h, {
              kind: "icon-text",
              tone: "primary",
              type: "submit",
              label: "Create key",
              busyLabel: "Creating…",
              icon: "key",
              busy: model.creating,
            }),
          ),
        ),
    );
};

/** A key's state as an icon and a word, as the downloads' status column draws it. */
const keyStatus = (h: H, revoked: boolean) =>
  h.span
    .class(
      `inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap ${
        revoked ? "text-slate-500 dark:text-slate-400" : "text-emerald-700 dark:text-emerald-400"
      }`,
    )
    .children(
      icon(h, revoked ? "revoke" : "done", { size: "size-4" }),
      revoked ? "Revoked" : "Active",
    );

/** The table of keys, in the downloads table's style; stacked rows when narrow. */
const keyTable = (h: H, keys: ReadonlyArray<ApiKeyInfo>, model: typeof Model.Type) => {
  // Active keys first, newest first; revoked keys after them.
  const sorted = [...keys].sort(
    (a, b) =>
      Number(a.revokedAt !== null) - Number(b.revokedAt !== null) ||
      b.createdAt.localeCompare(a.createdAt),
  );
  return h.table.class("data-table keys").children(
    h.caption.class("sr-only").children("API keys"),
    h.thead.children(
      h.tr.children(
        h.th
          .class("c-tile")
          .attr("scope", "col")
          .children(h.span.class("sr-only").children("Type")),
        h.th.class("c-name").attr("scope", "col").children("Name"),
        h.th.class("c-status").attr("scope", "col").children("Status"),
        h.th.class("c-made").attr("scope", "col").children("Made"),
        h.th.class("c-used").attr("scope", "col").children("Last used"),
        h.th
          .class("c-actions")
          .attr("scope", "col")
          .children(h.span.class("sr-only").children("Actions")),
      ),
    ),
    h.tbody.children(
      sorted.map((key) => {
        const revoked = key.revokedAt !== null;
        return h.tr
          .key(String(key.id))
          .attr("data-state", revoked ? "revoked" : "active")
          .children(
            h.td.class("c-tile").children(
              h.span
                .class(
                  `file-tile ring-1 ring-inset ${
                    revoked
                      ? "bg-slate-100 text-slate-500 ring-slate-200 dark:bg-slate-400/12 dark:text-slate-400 dark:ring-slate-400/20"
                      : "bg-emerald-100 text-emerald-700 ring-emerald-200 dark:bg-emerald-400/12 dark:text-emerald-300 dark:ring-emerald-400/20"
                  }`,
                )
                .attr("aria-hidden", "true")
                .children(icon(h, "key", { size: "size-4.5" })),
            ),
            h.th
              .class("c-name font-mono text-[0.9375rem] font-medium break-all")
              .attr("scope", "row")
              .children(key.name),
            h.td.class("c-status").attr("data-label", "Status").children(keyStatus(h, revoked)),
            h.td
              .class("c-made")
              .attr("data-label", "Made")
              .children(when(h, key.createdAt, model.now)),
            h.td
              .class("c-used")
              .attr("data-label", "Last used")
              .children(when(h, key.lastUsedAt, model.now)),
            h.td.class("c-actions").children(
              key.revokedAt === null
                ? h.div.class("flex justify-end").children(
                    menu(h, {
                      id: `key:${key.id}`,
                      open: model.menuFor === key.name,
                      onToggle: (open) => KeysMessage.ToggledMenu({ name: key.name, open }),
                      trigger: {
                        kind: "icon",
                        ghost: true,
                        label: `More actions for ${key.name}`,
                        icon: "more",
                      },
                      items: [
                        {
                          label: "Revoke",
                          icon: "revoke",
                          tone: "danger",
                          onClick: KeysMessage.ClickedRevoke({ name: key.name }),
                        },
                      ],
                    }),
                  )
                : h.span
                    .class("text-sm whitespace-nowrap text-slate-500 dark:text-slate-400")
                    .children(
                      "Revoked ",
                      h.time
                        .attrs({ datetime: key.revokedAt, title: formatDateTime(key.revokedAt) })
                        .children(formatRelative(key.revokedAt, model.now)),
                    ),
            ),
          );
      }),
    ),
  );
};

/** The new key's secret, shown once. Closed only by its button, so it is not lost to a stray Escape. */
const secretDialog = (h: H, created: (typeof Model.Type)["created"]) =>
  h.dialog
    .class(DIALOG)
    .attrs({ "aria-labelledby": h.id("secret-title"), "aria-describedby": h.id("secret-note") })
    .modal(created !== null)
    .children(
      created === null
        ? null
        : h.div.children(
            // No Close button: only the explicit answer below ends it.
            dialogTitle(h, h.id("secret-title"), `Key ${created.name} is ready`, null),
            h.p
              .class(`mt-3 ${WARNING}`)
              .attr("id", h.id("secret-note"))
              .children(
                "Copy it now: you will not see it again. Paste it into the extension's settings, or your script.",
              ),
            h.p.class(`${LABEL} mt-4`).attr("id", h.id("secret-label")).children("API key"),
            // Shown whole, wrapped, so it can be read and selected by hand too.
            h.div
              .class(
                "mt-1.5 flex items-start gap-2 rounded-lg border border-slate-300 bg-slate-100 p-2 pl-3 dark:border-slate-700 dark:bg-slate-950",
              )
              .children(
                h.code
                  .class("min-w-0 flex-1 self-center font-mono text-sm break-all select-all")
                  .attrs({ id: h.id("secret"), "aria-labelledby": h.id("secret-label") })
                  .children(Redacted.value(created.secret)),
                CopyButton(h, { props: { text: created.secret, what: "API key" } }),
              ),
            h.div.class("sheet-actions mt-6 flex justify-end").children(
              button(h, {
                kind: "icon-text",
                tone: "primary",
                label: "Done, I copied it",
                icon: "check",
                onClick: KeysMessage.ClosedSecretDialog(),
              }),
            ),
          ),
    );

/** The question before a revoke, with the key's unfinished downloads. */
const revokeDialog = (h: H, name: string | null, unfinished: number | null) =>
  h.dialog
    .class(DIALOG)
    .attr("aria-labelledby", h.id("revoke-title"))
    .modal(name !== null)
    .on("cancel", KeysMessage.ClosedRevokeDialog())
    .on("close", KeysMessage.ClosedRevokeDialog())
    .children(
      dialogTitle(
        h,
        h.id("revoke-title"),
        name === null ? "Revoke key?" : `Revoke ${name}?`,
        KeysMessage.ClosedRevokeDialog(),
      ),
      h.p
        .class("mt-2 text-sm")
        .children(
          "Whatever uses this key stops working at once. A new key can be made at any time.",
        ),
      name !== null && unfinished !== null && unfinished > 0
        ? h.p
            .class(`mt-3 ${WARNING}`)
            .children(
              `${name} has ${unfinished} unfinished ${unfinished === 1 ? "download" : "downloads"}. ${
                unfinished === 1 ? "It" : "They"
              } will keep running.`,
            )
        : null,
      h.div.class("sheet-actions mt-6 flex flex-wrap justify-end gap-2").children(
        button(h, {
          kind: "icon-text",
          tone: "danger",
          label: "Revoke key",
          icon: "revoke",
          onClick: KeysMessage.ConfirmedRevoke(),
        }),
        button(h, {
          kind: "text",
          label: "Keep key",
          autofocus: true,
          onClick: KeysMessage.ClosedRevokeDialog(),
        }),
      ),
    );

/** The API keys page, without its Layers, for tests. */
export const KeysNoDeps = Html.component({
  name: "Keys",
  model: Model,
  message: KeysMessage,
  events: KeysEvents,
  queries: {
    keys: {
      query: ListKeys,
      args: () => ({}),
      onChange: (result) =>
        Option.exists(AsyncResult.error(result), isSignedOut)
          ? KeysMessage.LostSession()
          : undefined,
    },
    jobs: {
      query: ListJobs,
      args: () => ({}),
      onChange: (result) =>
        Option.exists(AsyncResult.error(result), isSignedOut)
          ? KeysMessage.LostSession()
          : undefined,
    },
  },
  restore: restoreKeys,
}).make({
  init: () => ({
    form: blank,
    naming: false,
    menuFor: null,
    creating: false,
    created: null,
    revoking: null,
    notice: Notice.Idle(),
    now: 0,
  }),
  update: {
    ChangedName: ($, { value }) =>
      $.evolve({ form: KeyValidation.change("name", value), notice: () => Notice.Idle() }),
    LeftName: ($) => $.evolve({ form: KeyValidation.blur("name") }),
    SubmittedNewKey: ($) => {
      const form = KeyValidation.submit($.model.form);
      return Option.match(KeyValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: KeyFormRef })),
        onSome: ({ name }) =>
          $.model.creating
            ? $.model
            : $.evolve({ form: () => form, creating: true, notice: () => Notice.Idle() }).run(
                CreateKey.make({ name: name.trim() }),
              ),
      });
    },
    // The name dialog gives way to the secret's.
    SucceededCreateKey: ($, { name, secret }) =>
      $.evolve({
        form: () => blank,
        creating: false,
        naming: false,
        created: () => ({ name, secret }),
      }),
    FailedCreateKey: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ creating: false }).emit(KeysEvents.LostSession())
        : $.evolve({ creating: false, notice: () => Notice.Refused({ reason }) }),
    // The secret leaves the Model with its dialog.
    ClosedSecretDialog: ($) =>
      $.model.created === null
        ? $.model
        : $.evolve({
            notice: () => Notice.Done({ text: `Created key ${$.model.created?.name ?? ""}.` }),
            created: () => null,
          }),
    ClickedRevoke: ($, { name }) =>
      $.evolve({ revoking: name, menuFor: null, notice: () => Notice.Idle() }),
    ClosedRevokeDialog: ($) => ($.model.revoking === null ? $.model : $.evolve({ revoking: null })),
    ConfirmedRevoke: ($) =>
      $.model.revoking === null
        ? $.model
        : $.evolve({ revoking: null }).run(RevokeKey.make({ name: $.model.revoking })),
    SucceededRevokeKey: ($, { name }) =>
      $.evolve({
        notice: () =>
          Notice.Done({
            text: `Revoked ${name}. Its downloads carry on; it can no longer add any.`,
          }),
      }),
    FailedRevokeKey: ($, { status, reason }) =>
      status === 401
        ? $.emit(KeysEvents.LostSession())
        : $.evolve({ notice: () => Notice.Refused({ reason }) }),
    LostSession: ($) => $.emit(KeysEvents.LostSession()),
    Ticked: ($, { now }) => $.evolve({ now }),
    ClickedNewKey: ($) => $.evolve({ naming: true, notice: () => Notice.Idle() }),
    // Closing keeps the typed name, unless it is being sent.
    ClosedNewKeyDialog: ($) =>
      $.model.naming && !$.model.creating ? $.evolve({ naming: false }) : $.model,
    ToggledMenu: ($, { name, open }) =>
      open
        ? $.evolve({ menuFor: name })
        : $.model.menuFor === name
          ? $.evolve({ menuFor: null })
          : $.model,
    ClickedOpenNavigation: ($) => $.emit(KeysEvents.OpenedNavigation()),
  },
  subscriptions: () => [
    Subscription.make(
      "clock",
      Stream.fromEffectSchedule(Clock.currentTimeMillis, Schedule.spaced("30 seconds")).pipe(
        Stream.map((now) => KeysMessage.Ticked({ now })),
      ),
    ),
  ],
  head: () => [Head.title("API keys")],
  view: (h, model) => {
    const jobs = Option.getOrElse(AsyncResult.value(h.queries.jobs), () => []);
    const keys = AsyncResult.value(h.queries.keys);
    const revoking =
      model.revoking === null
        ? null
        : Option.getOrNull(
            Option.flatMap(keys, (all) =>
              Option.fromNullishOr(
                all.find((key) => key.name === model.revoking && key.revokedAt === null),
              ),
            ),
          );

    const all = Option.getOrElse(keys, () => []);
    const active = all.filter((key) => key.revokedAt === null).length;

    return panel(
      h,
      topBar(
        h,
        KeysMessage.ClickedOpenNavigation(),
        button(h, {
          kind: "icon-text",
          tone: "primary",
          label: "New key",
          icon: "add",
          attrs: { "aria-haspopup": "dialog" },
          onClick: KeysMessage.ClickedNewKey(),
        }),
      ),
      viewHeader(
        h,
        "API keys",
        Option.isNone(keys) ? "Loading…" : `${plural(all.length, "key")} · ${active} active`,
      ),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "API keys", tabindex: "0" })
        .children(
          h.p
            .class(`px-5 pt-3 pb-1 max-w-3xl ${HINT}`)
            .children(
              "The Chrome extension and scripts use a key to add and control downloads. Managing keys needs this sign-in.",
            ),
          // Inert while a dialog is open, so the dialog's own status is the one heard.
          h.div
            .class("banner")
            .attr("role", "status")
            .children(
              Notice.match(model.notice, {
                Idle: () => null,
                Done: ({ text }) => h.p.class(SUCCESS).children(text),
                // A refusal of a new key shows in its dialog.
                Refused: ({ reason }) =>
                  model.naming ? null : h.p.class(FAILURE).children(reason),
              }),
            ),
          Option.match(keys, {
            onNone: () =>
              AsyncResult.isFailure(h.queries.keys)
                ? h.div.class("p-4").children(
                    failure(
                      h,
                      Option.match(AsyncResult.error(h.queries.keys), {
                        onNone: () => "Can't list the keys.",
                        onSome: ({ reason }) => reason,
                      }),
                    ),
                  )
                : h.div.class("px-5").children(waiting(h, "Loading keys…")),
            onSome: (list) =>
              list.length === 0
                ? h.div
                    .class("empty-state")
                    .children(
                      h.span.class("empty-icon").children(icon(h, "key", { size: "size-6" })),
                      h.p
                        .class("text-base font-semibold text-slate-900 dark:text-slate-100")
                        .children("No keys yet."),
                      h.p
                        .class("max-w-sm text-sm text-slate-500 dark:text-slate-400")
                        .children("Make one with New key for the Chrome extension."),
                    )
                : keyTable(h, list, model),
          }),
        ),
      statusBar(h, [
        h.span.children(
          Option.isNone(keys) ? "…" : `${active} active · ${all.length - active} revoked`,
        ),
      ]),
      newKeyDialog(h, model),
      secretDialog(h, model.created),
      revokeDialog(h, model.revoking, revoking === null ? null : unfinishedBy(revoking, jobs)),
    );
  },
});

/** The API keys page with its Layers. The root provides the Eden client and clipboard. */
export const Keys = KeysNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(ListKeys.layer, CreateKey.layer, RevokeKey.layer).pipe(
      Layer.provide(KeysApi.layer),
      Layer.merge(ListJobs.layer.pipe(Layer.provide(JobsApi.layer))),
    ),
  ),
);
