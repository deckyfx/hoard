import { Clock, Layer, Option, Schedule, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, Subscription } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { plural } from "../../downloads/list.ts";
import { ListJobs } from "../../downloads/queries/ListJobs.ts";
import { JobsApi } from "../../downloads/services/JobsApi.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { panel, statusBar, topBar, viewHeader } from "../../shell/Panel.ts";
import { CreateKey, RevokeKey } from "../commands.ts";
import { ListKeys } from "../queries/ListKeys.ts";
import { activeKey, KeyValidation, unfinishedBy } from "../rules.ts";
import { KeysApi } from "../services/KeysApi.ts";
import { keyTable } from "../views/KeyTable.ts";
import { KeyFormRef, newKeyDialog } from "../views/NewKeyDialog.ts";
import { revokeDialog } from "../views/RevokeDialog.ts";
import { secretDialog } from "../views/SecretDialog.ts";
import { KeysEvents, KeysMessage, KeysModel, KeysNotice } from "./model.ts";

export { KeysEvents, KeysMessage } from "./model.ts";
export { KeyValidation, unfinishedBy } from "../rules.ts";
export { CreateKey, RevokeKey } from "../commands.ts";

const blank = KeyValidation.init({ name: "" });

/**
 * What Back and forward bring back: the typed name, and nothing in flight or
 * on screen for a moment. A saved `creating` would wait for a request that is
 * not running, and a dialog must not reopen on its own, least of all the one
 * with a secret that is gone with the page.
 */
export const restoreKeys = (model: KeysModel): KeysModel => ({
  ...model,
  naming: false,
  menuFor: null,
  creating: false,
  created: null,
  revoking: null,
  notice: KeysNotice.Idle(),
});

/** The API keys page, without its Layers, for tests. */
export const KeysNoDeps = Html.component({
  name: "Keys",
  model: KeysModel,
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
    notice: KeysNotice.Idle(),
    now: 0,
  }),
  update: {
    ChangedName: ($, { value }) =>
      $.evolve({ form: KeyValidation.change("name", value), notice: () => KeysNotice.Idle() }),
    LeftName: ($) => $.evolve({ form: KeyValidation.blur("name") }),
    SubmittedNewKey: ($) => {
      const form = KeyValidation.submit($.model.form);
      return Option.match(KeyValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: KeyFormRef })),
        onSome: ({ name }) =>
          $.model.creating
            ? $.model
            : $.evolve({ form: () => form, creating: true, notice: () => KeysNotice.Idle() }).run(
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
        : $.evolve({ creating: false, notice: () => KeysNotice.Refused({ reason }) }),
    // The secret leaves the Model with its dialog.
    ClosedSecretDialog: ($) =>
      $.model.created === null
        ? $.model
        : $.evolve({
            notice: () => KeysNotice.Done({ text: `Created key ${$.model.created?.name ?? ""}.` }),
            created: () => null,
          }),
    ClickedRevoke: ($, { name }) =>
      $.evolve({ revoking: name, menuFor: null, notice: () => KeysNotice.Idle() }),
    ClosedRevokeDialog: ($) => ($.model.revoking === null ? $.model : $.evolve({ revoking: null })),
    ConfirmedRevoke: ($) =>
      $.model.revoking === null
        ? $.model
        : $.evolve({ revoking: null }).run(RevokeKey.make({ name: $.model.revoking })),
    SucceededRevokeKey: ($, { name }) =>
      $.evolve({
        notice: () =>
          KeysNotice.Done({
            text: `Revoked ${name}. Its downloads carry on; it can no longer add any.`,
          }),
      }),
    FailedRevokeKey: ($, { status, reason }) =>
      status === 401
        ? $.emit(KeysEvents.LostSession())
        : $.evolve({ notice: () => KeysNotice.Refused({ reason }) }),
    LostSession: ($) => $.emit(KeysEvents.LostSession()),
    Ticked: ($, { now }) => $.evolve({ now }),
    ClickedNewKey: ($) => $.evolve({ naming: true, notice: () => KeysNotice.Idle() }),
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
    const all = Option.getOrElse(keys, () => []);
    const revoking = activeKey(all, model.revoking);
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
          liveRegion(h, "status")
            .class("banner")
            .children(
              KeysNotice.match(model.notice, {
                Idle: () => null,
                Done: ({ text }) => Notice(h, "success").children(text),
                // A refusal of a new key shows in its dialog.
                Refused: ({ reason }) =>
                  model.naming ? null : Notice(h, "danger").children(reason),
              }),
            ),
          Option.match(keys, {
            onNone: () =>
              AsyncResult.isFailure(h.queries.keys)
                ? h.div.class("p-4").children(
                    Notice(h, "danger", { announce: true }).children(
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
