import { Option, Redacted, Schema } from "effect";
import { UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice, NOTICE_TONE } from "../../../ui/Notice.ts";
import { CARD, HINT, INPUT } from "../../../ui/tokens.ts";
import { isInsecureRemote, keysPageUrl } from "../../shared/url.ts";

import { SaveSettings, TestConnection } from "../commands.ts";
import { OptionsMessage, Secret, SettingsValidation } from "../model.ts";

export { describeKey, SaveSettings, TestConnection } from "../commands.ts";
export { OptionsMessage, SettingsValidation } from "../model.ts";

/**
 * Where keys are made: the dashboard's API keys page on the server in the
 * form, opened in a new tab; plain words until the address is usable.
 */
const keysHint = <M>(h: Html.H<M>, server: string) => {
  const keysPage = keysPageUrl(server);
  return h.p.class(HINT).children(
    "No key yet? Make one in the Hoard dashboard, under ",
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
  notice: SettingsNotice,
});

/**
 * The server address, key and cookie choice. Without its Layers, for tests.
 * Its props are the saved values it starts from.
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
}).make({
  init: ($) => ({
    form: SettingsValidation.init({ server: $.props.server, apiKey: $.props.apiKey }),
    cookies: $.props.cookies,
    showKey: false,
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
    SucceededAction: ($, { text }) =>
      $.evolve({ notice: () => SettingsNotice.Succeeded({ text }) }),
    FailedAction: ($, { reason }) => $.evolve({ notice: () => SettingsNotice.Failed({ reason }) }),
  },
  view: (h, model) => {
    const { fields } = SettingsValidation.validate(model.form);
    // The fields stay as submitted, so a result is never shown for other values.
    const busy = h.isRunning(SaveSettings) || h.isRunning(TestConnection);

    /** A card of related fields: what they are for on the left, the fields on the right. */
    const group = <const C extends ReadonlyArray<View.Input<typeof OptionsMessage.Type, unknown>>>(
      title: string,
      about: string,
      ...fields: C
    ) =>
      h.section
        .class(`${CARD} grid gap-4 p-5 md:grid-cols-[minmax(12rem,1fr)_3fr] md:gap-10`)
        .children(
          h.div.children(
            h.h2.class("text-base font-semibold").children(title),
            h.p.class(`mt-1 ${HINT}`).children(about),
          ),
          h.div.class("min-w-0 space-y-5").children(...fields),
        );

    return h.form
      .ref(SettingsForm)
      .class("w-full space-y-5")
      .attr("novalidate", "")
      .on("submit", OptionsMessage.SubmittedForm())
      .children(
        group(
          "Server",
          "Where your Hoard runs, and the API key that lets this browser use it.",
          field(h, {
            name: "server",
            label: "Server address",
            error: firstError(fields.server),
            errorRole: "alert",
            className: "max-w-2xl space-y-1.5",
            control: (wiring) =>
              h.input
                .class(INPUT)
                .attrs({
                  ...wiring,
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
          }).children(
            isInsecureRemote(fields.server.value.trim())
              ? Notice(h, "warning").children(
                  "Plain http to another machine is not encrypted: your API key and cookies can be read on the way. Use https.",
                )
              : null,
          ),
          field(h, {
            name: "apiKey",
            id: h.id("key"),
            label: "API key",
            error: firstError(fields.apiKey),
            errorRole: "alert",
            className: "max-w-2xl space-y-1.5",
            control: (wiring) =>
              h.div.class("flex gap-2").children(
                h.input
                  .class(`${INPUT} font-mono`)
                  .attrs({
                    ...wiring,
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
          }).children(keysHint(h, fields.server.value)),
        ),
        group(
          "Cookies",
          "For files that sit behind a login on the site you are downloading from.",
          h.div.class("max-w-2xl space-y-1.5").children(
            h.label
              .class(
                `flex cursor-pointer items-start gap-3 text-sm font-medium ${busy ? "opacity-60" : ""}`,
              )
              .children(
                h.input
                  .class(
                    "mt-0.5 size-4 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:focus-visible:outline-emerald-400",
                  )
                  .attrs({ type: "checkbox", "aria-describedby": h.id("cookies-hint") })
                  .disabled(busy)
                  .checked(model.cookies)
                  .on("change", OptionsMessage.ToggledCookies()),
                "Send cookies, so downloads behind a login work",
              ),
            h.p
              .class(`${HINT} pl-7`)
              .attr("id", h.id("cookies-hint"))
              .children(
                "Chrome will ask to let Hoard access all sites. Cookies are read only for a download you confirm, and go only to your server.",
              ),
          ),
        ),
        h.div.class("flex flex-wrap items-center gap-3").children(
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Save",
            icon: "save",
            busy: h.isRunning(SaveSettings),
            disabled: busy,
          }),
          button(h, {
            kind: "icon-text",
            label: "Test connection",
            busyLabel: "Testing…",
            icon: "test",
            busy: h.isRunning(TestConnection),
            disabled: busy,
            onClick: OptionsMessage.ClickedTest(),
          }),
          // Always in the accessibility tree (`sr-only`, not `hidden`), so screen readers
          // hear what appears in it.
          h.p
            .attr("role", "status")
            .class(
              SettingsNotice.match(model.notice, {
                Idle: () => "sr-only",
                Succeeded: () => `${NOTICE_TONE.success} w-full max-w-2xl`,
                Failed: () => `${NOTICE_TONE.danger} w-full max-w-2xl`,
              }),
            )
            .children(
              SettingsNotice.match(model.notice, {
                Idle: () => null,
                Succeeded: ({ text }) => text,
                Failed: ({ reason }) => reason,
              }),
            ),
        ),
      );
  },
});
