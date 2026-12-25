import { Option, Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { confirmDialog } from "../../../ui/Dialog.ts";
import { fieldWiring, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice, NOTICE_TONE } from "../../../ui/Notice.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { ERROR, INPUT } from "../../../ui/tokens.ts";
import { isInsecureRemote, keysPageUrl } from "../../shared/url.ts";
import { ResetSettings, SaveSettings, TestConnection } from "../commands.ts";
import { OptionsMessage, Secret, SettingsValidation } from "../model.ts";
import { settingRow, settingsCard } from "../views/rows.ts";

export { describeKey, ResetSettings, SaveSettings, TestConnection } from "../commands.ts";
export { OptionsMessage, SettingsValidation } from "../model.ts";

/**
 * Where keys are made: the dashboard's API keys page on the server in the
 * form, opened in a new tab; plain words until the address is usable.
 */
const keysHint = <M>(h: Html.H<M>, server: string) => {
  const keysPage = keysPageUrl(server);
  return h.span.children(
    "The key that lets this browser add downloads. No key yet? Make one in the Hoard dashboard, under ",
    keysPage !== null
      ? h.a
          .class(
            "font-medium text-emerald-700 underline hover:text-emerald-800 dark:text-emerald-400 dark:hover:text-emerald-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600",
          )
          .attrs({
            href: keysPage,
            target: "_blank",
            rel: "noopener noreferrer",
          })
          .children("API keys", h.span.class("sr-only").children(" (opens in a new tab)"))
      : "API keys",
    ".",
  );
};

/** Root of the form, to focus its first invalid field. */
const SettingsForm = Html.ref("SettingsForm", "form");

const SettingsNotice = UiSchema.TaggedEnum({
  Idle: {},
  Succeeded: { text: Schema.String },
  Failed: { reason: Schema.String },
});

const Model = Schema.Struct({
  form: SettingsValidation.State,
  cookies: Schema.Boolean,
  showKey: Schema.Boolean,
  /** "Reset to defaults" waits for a yes. */
  confirmingReset: Schema.Boolean,
  notice: SettingsNotice,
});

/** What the form tells the page. */
export const OptionsEvents = UiSchema.TaggedEnum({
  /** Everything was forgotten: what other cards still hold is stale. */
  Reset: {},
});

/** The form's fields, as on first use. */
const BLANK = { server: "", apiKey: Redacted.make("") };

type H = Html.H<typeof OptionsMessage.Type>;

/** A field's error line, always in the page so it is announced as it appears. */
const errorLine = (h: H, id: string, error: string | null) =>
  h.p.class(ERROR).attrs({ id, role: "alert" }).children(error);

/**
 * The server address, key and cookie choice, with Save, Test connection and
 * Reset to defaults. Without its Layers, for tests. Its props are the saved
 * values it starts from.
 */
export const OptionsFormNoDeps = Html.component({
  name: "OptionsForm",
  props: Schema.Struct({
    server: Schema.String,
    apiKey: Secret,
    cookies: Schema.Boolean,
  }),
  model: Model,
  message: OptionsMessage,
  events: OptionsEvents,
}).make({
  init: ($) => ({
    form: SettingsValidation.init({ server: $.props.server, apiKey: $.props.apiKey }),
    cookies: $.props.cookies,
    showKey: false,
    confirmingReset: false,
    notice: SettingsNotice.Idle(),
  }),
  update: {
    ChangedServer: ($, { value }) =>
      $.evolve({
        form: SettingsValidation.change("server", value),
        notice: () => SettingsNotice.Idle(),
      }),
    ChangedApiKey: ($, { value }) =>
      $.evolve({
        form: SettingsValidation.change("apiKey", value),
        notice: () => SettingsNotice.Idle(),
      }),
    LeftField: ($, { name }) => $.evolve({ form: SettingsValidation.blur(name) }),
    ToggledCookies: ($) => $.evolve({ cookies: (cookies) => !cookies }),
    ToggledShowKey: ($) => $.evolve({ showKey: (show) => !show }),
    SubmittedForm: ($) => {
      const form = SettingsValidation.submit($.model.form);
      return Option.match(SettingsValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: SettingsForm })),
        onSome: ({ server, apiKey }) =>
          $.evolve({ form: () => form, notice: () => SettingsNotice.Idle() }).run(
            SaveSettings.make({ server, apiKey, cookies: $.model.cookies }),
          ),
      });
    },
    ClickedTest: ($) => {
      const form = SettingsValidation.submit($.model.form);
      return Option.match(SettingsValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: SettingsForm })),
        onSome: ({ server, apiKey }) =>
          $.evolve({ form: () => form, notice: () => SettingsNotice.Idle() }).run(
            TestConnection.make({ server, apiKey }),
          ),
      });
    },
    ClickedReset: ($) => $.evolve({ confirmingReset: true }),
    ClosedResetDialog: ($) => $.evolve({ confirmingReset: false }),
    ConfirmedReset: ($) =>
      $.evolve({ confirmingReset: false, notice: () => SettingsNotice.Idle() }).run(
        ResetSettings.make(),
      ),
    SucceededAction: ($, { text }) =>
      $.evolve({ notice: () => SettingsNotice.Succeeded({ text }) }),
    FailedAction: ($, { reason }) => $.evolve({ notice: () => SettingsNotice.Failed({ reason }) }),
    SucceededReset: ($, { text }) =>
      $.evolve({
        form: () => SettingsValidation.init(BLANK),
        cookies: false,
        showKey: false,
        notice: () => SettingsNotice.Succeeded({ text }),
      }).emit(OptionsEvents.Reset()),
  },
  view: (h, model) => {
    const { fields } = SettingsValidation.validate(model.form);
    // The fields stay as submitted, so a result is never shown for other values.
    const busy =
      h.isRunning(SaveSettings) || h.isRunning(TestConnection) || h.isRunning(ResetSettings);
    const ids = {
      server: h.id("server"),
      key: h.id("key"),
      cookies: h.id("cookies"),
      card: h.id("card"),
    };
    const serverError = firstError(fields.server);
    const keyError = firstError(fields.apiKey);
    const server = fieldWiring({
      id: ids.server,
      hintId: h.id("server-hint"),
      errorId: h.id("server-error"),
      hint: "",
      error: serverError,
    });
    const key = fieldWiring({
      id: ids.key,
      hintId: h.id("key-hint"),
      errorId: h.id("key-error"),
      hint: "",
      error: keyError,
    });

    return h.div.class("space-y-6").children(
      h.form
        .ref(SettingsForm)
        .attr("novalidate", "")
        .on("submit", OptionsMessage.SubmittedForm())
        .children(
          settingsCard(h, "Connection", ids.card).children(
            settingRow(h, {
              key: "server",
              layout: "wide",
              title: "Server address",
              controlId: ids.server,
              descriptionId: h.id("server-hint"),
              description: "Where your Hoard runs, such as https://hoard.example.com.",
              control: [
                h.input
                  .key("input")
                  .class(`${INPUT} max-w-xl`)
                  .attrs({
                    ...server,
                    name: "server",
                    type: "url",
                    required: "",
                    autocomplete: "url",
                    spellcheck: "false",
                    autocapitalize: "none",
                    placeholder: "https://hoard.example.com",
                    readonly: busy ? "" : undefined,
                  })
                  .value(fields.server.value)
                  .on("input", ({ value }) => OptionsMessage.ChangedServer({ value }))
                  .on("blur", OptionsMessage.LeftField({ name: "server" })),
                errorLine(h, h.id("server-error"), serverError).key("error"),
                isInsecureRemote(fields.server.value.trim())
                  ? Notice(h, "warning", { className: "max-w-xl" })
                      .key("insecure")
                      .children(
                        "Plain http to another machine is not encrypted: your API key and cookies can be read on the way. Use https.",
                      )
                  : null,
              ],
            }),
            settingRow(h, {
              key: "key",
              layout: "wide",
              title: "API key",
              controlId: ids.key,
              descriptionId: h.id("key-hint"),
              description: keysHint(h, fields.server.value),
              control: [
                h.div
                  .key("input")
                  .class("flex max-w-xl gap-2")
                  .children(
                    h.input
                      .class(`${INPUT} font-mono`)
                      .attrs({
                        ...key,
                        type: model.showKey ? "text" : "password",
                        required: "",
                        autocomplete: "current-password",
                        spellcheck: "false",
                        autocapitalize: "none",
                        readonly: busy ? "" : undefined,
                      })
                      .value(Redacted.value(fields.apiKey.value))
                      .on("input", ({ value }) =>
                        OptionsMessage.ChangedApiKey({ value: Redacted.make(value) }),
                      )
                      .on("blur", OptionsMessage.LeftField({ name: "apiKey" })),
                    // One name, its state in `aria-pressed`, the glyph following it.
                    button(h, {
                      kind: "icon",
                      label: "Show API key",
                      icon: model.showKey ? "hide" : "show",
                      pressed: model.showKey,
                      onClick: OptionsMessage.ToggledShowKey(),
                    }),
                  ),
                errorLine(h, h.id("key-error"), keyError).key("error"),
              ],
            }),
            settingRow(h, {
              key: "cookies",
              layout: "inline",
              title: "Send cookies",
              controlId: ids.cookies,
              descriptionId: h.id("cookies-hint"),
              description:
                "So downloads behind a login work. Chrome will ask to let Hoard access all sites. Cookies are read only for a download or page you send, and go only to your server. A YouTube account used for downloads can be flagged by YouTube.",
              control: toggleSwitch(h, {
                id: ids.cookies,
                checked: model.cookies,
                disabled: busy,
                describedBy: h.id("cookies-hint"),
                onChange: OptionsMessage.ToggledCookies(),
              }),
            }),
            actions(h, model.notice, {
              saving: h.isRunning(SaveSettings),
              testing: h.isRunning(TestConnection),
              busy,
            }),
          ),
        ),
      confirmDialog(h, {
        titleId: h.id("reset-title"),
        title: "Reset to defaults?",
        open: model.confirmingReset,
        confirm: { label: "Reset", icon: "retry", onClick: OptionsMessage.ConfirmedReset() },
        keep: "Keep settings",
        onClose: OptionsMessage.ClosedResetDialog(),
        body: [
          h.p
            .key("text")
            .class("mt-2 text-sm")
            .children(
              "This forgets the server address and the API key, turns cookies off, and gives back all site access Chrome lists for the extension. The key itself keeps working on the server.",
            ),
        ],
      }),
    );
  },
});

/** The card's footer: test on the left; reset and save, the commit, on the right; then the outcome. */
const actions = (
  h: H,
  notice: typeof SettingsNotice.Type,
  state: { readonly saving: boolean; readonly testing: boolean; readonly busy: boolean },
) =>
  h.div
    .key("actions")
    .class("space-y-4 border-t border-slate-200 py-5 dark:border-slate-800")
    .children(
      h.div.class("flex flex-wrap items-center gap-3").children(
        button(h, {
          kind: "icon-text",
          label: "Test connection",
          busyLabel: "Testing…",
          icon: "test",
          busy: state.testing,
          disabled: state.busy,
          onClick: OptionsMessage.ClickedTest(),
        }),
        h.div.class("ml-auto flex flex-wrap items-center gap-3").children(
          button(h, {
            kind: "text",
            label: "Reset to defaults",
            disabled: state.busy,
            onClick: OptionsMessage.ClickedReset(),
          }),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Save",
            icon: "save",
            busy: state.saving,
            disabled: state.busy,
          }),
        ),
      ),
      // Always in the accessibility tree (`sr-only`, not `hidden`), so screen readers
      // hear what appears in it.
      h.p
        .attrs({ role: "status", "aria-label": "Connection" })
        .class(
          SettingsNotice.match(notice, {
            Idle: () => "sr-only",
            Succeeded: () => NOTICE_TONE.success,
            Failed: () => NOTICE_TONE.danger,
          }),
        )
        .children(
          SettingsNotice.match(notice, {
            Idle: () => null,
            Succeeded: ({ text }) => text,
            Failed: ({ reason }) => reason,
          }),
        ),
    );
