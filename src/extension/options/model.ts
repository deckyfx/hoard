/** The options form's Schemas: its rules and messages, shared by the form and its Commands. */
import { Redacted, Schema } from "effect";
import { UiSchema, Validation } from "effect/ui";

import { isDownloadable } from "../shared/url.ts";

/** The API key as typed: redacted wherever it goes. */
export const Secret = Schema.Redacted(Schema.String);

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

/** The fields of the settings form. */
export const FieldName = Schema.Literals(["server", "apiKey"]);

/** Facts the form reacts to. */
export const OptionsMessage = UiSchema.TaggedEnum({
  ChangedServer: { value: Schema.String },
  ChangedApiKey: { value: Secret },
  LeftField: { name: FieldName },
  ToggledCookies: {},
  ToggledShowKey: {},
  SubmittedForm: {},
  ClickedTest: {},
  ClickedReset: {},
  ClosedResetDialog: {},
  ConfirmedReset: {},
  SucceededAction: { text: Schema.String },
  FailedAction: { reason: Schema.String },
  /** The settings are gone: the form starts over, blank. */
  SucceededReset: { text: Schema.String },
});
