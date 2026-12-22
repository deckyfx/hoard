import { Effect, Option, Redacted, Schema } from "effect";
import { Command, UiSchema, Validation, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import type { Caller } from "../../../domain/Auth.ts";
import { HostAccess, SettingsStore } from "../../shared/Browser.ts";
import { HoardClient, request } from "../../shared/HoardClient.ts";
import { button } from "../../../ui/IconButton.ts";
import { CARD, ERROR, FAILURE, HINT, INPUT, LABEL, SUCCESS, WARNING } from "../../shared/styles.ts";
import {
  ALL_SITES,
  isDownloadable,
  isInsecureRemote,
  keysPageUrl,
  normalizeServer,
  originPattern,
} from "../../shared/url.ts";

const Secret = Schema.Redacted(Schema.String);

/** Rules of the settings form. */
export const SettingsValidation = Validation.make(
  {
    server: {
      required: "Enter the server address",
      rules: [
        [
          (server) => isDownloadable(server.trim()),
          "Start with https:// or http://, such as https://hoard.example.com",
        ],
      ],
    },
    apiKey: {
      value: Secret,
      required: "Enter an API key",
      rules: [[(key) => Redacted.value(key).startsWith("hk_"), "API keys start with hk_"]],
    },
  },
  { mode: "onBlur" },
);

const FieldName = Schema.Literals(["server", "apiKey"]);

/** Facts the form reacts to. */
export const OptionsMessage = UiSchema.TaggedEnum({
  ChangedServer: { value: Schema.String },
  ChangedApiKey: { value: Secret },
  LeftField: { name: FieldName },
  ToggledCookies: {},
  ToggledShowKey: {},
  SubmittedForm: {},
  ClickedTest: {},
  SucceededAction: { text: Schema.String },
  FailedAction: { reason: Schema.String },
});

/**
 * Asks Chrome for access to the server, and to every site when cookies should
 * be sent, then saves. The request comes first, before anything else is
 * awaited: Chrome allows it only shortly after the click.
 */
export class SaveSettings extends Command.Service<SaveSettings>()("extension/SaveSettings", {
  args: { server: Schema.String, apiKey: Secret, cookies: Schema.Boolean },
  success: OptionsMessage,
}) {
  /** Runs over permissions and storage. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* HostAccess;
      const store = yield* SettingsStore;
      return ({ server, apiKey, cookies }) =>
        Effect.gen(function* () {
          const address = normalizeServer(server);
          const pattern = originPattern(address);
          if (pattern === null) {
            return OptionsMessage.FailedAction({ reason: "That is not a web address" });
          }
          const granted = yield* access.request(cookies ? [pattern, ...ALL_SITES] : [pattern]);
          if (!granted) {
            return OptionsMessage.FailedAction({
              reason: "Not saved: Chrome was not allowed to access the server",
            });
          }
          // Turning cookies off also takes the grant back, so it does not linger.
          let lingers = false;
          if (!cookies && (yield* access.has(ALL_SITES))) {
            yield* access.remove(ALL_SITES);
            // Chrome subtracts by coverage, so the server's access may have gone
            // with it, if all sites had covered it. Ask again, still on the click.
            if (!(yield* access.has([pattern])) && !(yield* access.request([pattern]))) {
              return OptionsMessage.FailedAction({
                reason: "Not saved: removing access to all sites also removed access to the server",
              });
            }
            // Chrome may report success and keep the grant. Cookies stay off
            // either way, because the saved choice is checked as well.
            lingers = yield* access.has(ALL_SITES);
          }
          const previous = yield* store.load;
          yield* store.save({ server: address, apiKey, cookies });
          const old = Option.getOrNull(
            Option.map(previous, (settings) => originPattern(settings.server)),
          );
          if (old !== null && old !== pattern) yield* Effect.ignore(access.remove([old]));
          return OptionsMessage.SucceededAction({
            text: lingers
              ? "Settings saved. Chrome still lists access to all sites, but cookies will not be sent."
              : "Settings saved.",
          });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(OptionsMessage.FailedAction({ reason: error.reason })),
          ),
        );
    }),
  );
}

/** What a successful connection test says. Every key may use the jobs API. */
export const describeKey = (me: Caller): string =>
  me.kind === "key" ? `Connected as key "${me.name}".` : `Connected as admin "${me.username}".`;

/** Calls `GET /api/me` with the values in the form, saved or not. */
export class TestConnection extends Command.Service<TestConnection>()("extension/TestConnection", {
  args: { server: Schema.String, apiKey: Secret },
  success: OptionsMessage,
}) {
  /** Runs over permissions and Eden. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* HostAccess;
      const clients = yield* HoardClient;
      return ({ server, apiKey }) =>
        Effect.gen(function* () {
          const address = normalizeServer(server);
          const pattern = originPattern(address);
          if (pattern === null || !(yield* access.request([pattern]))) {
            return OptionsMessage.FailedAction({
              reason: "Chrome was not allowed to access the server",
            });
          }
          const client = clients.connect({ server: address, apiKey });
          const me = yield* request(() => client.api.me.get());
          return OptionsMessage.SucceededAction({ text: describeKey(me) });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(OptionsMessage.FailedAction({ reason: error.reason })),
          ),
        );
    }),
  );
}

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

const Notice = UiSchema.TaggedEnum({
  Idle: {},
  Succeeded: { text: Schema.String },
  Failed: { reason: Schema.String },
});

const Model = Schema.Struct({
  form: SettingsValidation.State,
  cookies: Schema.Boolean,
  showKey: Schema.Boolean,
  notice: Notice,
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
    notice: Notice.Idle(),
  }),
  update: {
    ChangedServer: ($, { value }) =>
      $.evolve({ form: SettingsValidation.change("server", value), notice: () => Notice.Idle() }),
    ChangedApiKey: ($, { value }) =>
      $.evolve({ form: SettingsValidation.change("apiKey", value), notice: () => Notice.Idle() }),
    LeftField: ($, { name }) => $.evolve({ form: SettingsValidation.blur(name) }),
    ToggledCookies: ($) => $.evolve({ cookies: (cookies) => !cookies }),
    ToggledShowKey: ($) => $.evolve({ showKey: (show) => !show }),
    SubmittedForm: ($) => {
      const form = SettingsValidation.submit($.model.form);
      return Option.match(SettingsValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: SettingsForm })),
        onSome: ({ server, apiKey }) =>
          $.evolve({ form: () => form, notice: () => Notice.Idle() }).run(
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
          $.evolve({ form: () => form, notice: () => Notice.Idle() }).run(
            TestConnection.make({ server, apiKey }),
          ),
      });
    },
    SucceededAction: ($, { text }) => $.evolve({ notice: () => Notice.Succeeded({ text }) }),
    FailedAction: ($, { reason }) => $.evolve({ notice: () => Notice.Failed({ reason }) }),
  },
  view: (h, model) => {
    const { fields } = SettingsValidation.validate(model.form);
    const invalid = (name: typeof FieldName.Type) => fields[name]._tag === "Invalid";
    const error = (name: typeof FieldName.Type) => {
      const field = fields[name];
      return h.p
        .class(ERROR)
        .attr("id", h.id(`${name}-error`))
        .attr("role", "alert")
        .children(field._tag === "Invalid" ? field.errors[0] : null);
    };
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
          h.div.class("max-w-2xl space-y-1.5").children(
            h.label.class(LABEL).attr("for", h.id("server")).children("Server address"),
            h.input
              .class(INPUT)
              .attrs({
                id: h.id("server"),
                name: "server",
                type: "url",
                required: "",
                autocomplete: "url",
                spellcheck: "false",
                autocapitalize: "none",
                placeholder: "https://hoard.example.com",
                readonly: busy ? "" : undefined,
                "aria-invalid": invalid("server") ? "true" : undefined,
                "aria-describedby": h.id("server-error"),
              })
              .value(fields.server.value)
              .on("input", ({ value }) => OptionsMessage.ChangedServer({ value }))
              .on("blur", OptionsMessage.LeftField({ name: "server" })),
            error("server"),
            isInsecureRemote(fields.server.value.trim())
              ? h.p
                  .class(WARNING)
                  .children(
                    "Plain http to another machine is not encrypted: your API key and cookies can be read on the way. Use https.",
                  )
              : null,
          ),
          h.div.class("max-w-2xl space-y-1.5").children(
            h.label.class(LABEL).attr("for", h.id("key")).children("API key"),
            h.div.class("flex gap-2").children(
              h.input
                .class(`${INPUT} font-mono`)
                .attrs({
                  id: h.id("key"),
                  type: model.showKey ? "text" : "password",
                  required: "",
                  autocomplete: "current-password",
                  spellcheck: "false",
                  autocapitalize: "none",
                  readonly: busy ? "" : undefined,
                  "aria-invalid": invalid("apiKey") ? "true" : undefined,
                  "aria-describedby": h.id("apiKey-error"),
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
            error("apiKey"),
            keysHint(h, fields.server.value),
          ),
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
              Notice.match(model.notice, {
                Idle: () => "sr-only",
                Succeeded: () => `${SUCCESS} w-full max-w-2xl`,
                Failed: () => `${FAILURE} w-full max-w-2xl`,
              }),
            )
            .children(
              Notice.match(model.notice, {
                Idle: () => null,
                Succeeded: ({ text }) => text,
                Failed: ({ reason }) => reason,
              }),
            ),
        ),
      );
  },
});
