/**
 * The Tools page's Schemas: its Model, messages and events. Their own module,
 * so the cards, the EJS choice and the update dialog draw with them without
 * importing the page.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import { EjsEngine, EjsSetting, ToolId, ToolInfo, UpdatedTool } from "../../../domain/Tools.ts";

/** What a card's program is doing now. */
export const ToolAction = Schema.Literals(["check", "update", "remove"]);

/** Decoded form of {@link ToolAction}. */
export type ToolAction = typeof ToolAction.Type;

/** Facts the Tools page reacts to. */
export const ToolsMessage = UiSchema.TaggedEnum({
  /** A request was refused because the sign-in is gone. */
  LostSession: {},
  ClickedOpenNavigation: {},
  ClickedCheck: { id: ToolId },
  SucceededCheck: { tool: ToolInfo },
  FailedCheck: { id: ToolId, status: Schema.Finite, reason: Schema.String },
  /**
   * Update was pressed for `version`, or Install (`null`: whatever is newest).
   * An update asks first; an install does not, as nothing uses Deno yet.
   */
  ClickedUpdate: { id: ToolId, version: Schema.NullOr(Schema.String) },
  /** The restart box was flipped; its new state is the opposite of the Model's. */
  ToggledRestart: {},
  ConfirmedUpdate: {},
  ClosedUpdateDialog: {},
  SucceededUpdate: { id: ToolId, updated: UpdatedTool },
  FailedUpdate: { id: ToolId, status: Schema.Finite, reason: Schema.String },
  /** "Use the image's version", or Remove for Deno. */
  ClickedRemoveUpdate: { id: ToolId },
  SucceededRemoveUpdate: { tool: ToolInfo },
  FailedRemoveUpdate: { id: ToolId, status: Schema.Finite, reason: Schema.String },
  /** The saved EJS choice could not be read; asks again. */
  ClickedRetryEjs: {},
  ChoseEjs: { engine: EjsEngine },
  SubmittedEjs: {},
  SucceededSaveEjs: { setting: EjsSetting },
  FailedSaveEjs: { status: Schema.Finite, reason: Schema.String },
});

/** Decoded form of {@link ToolsMessage}. */
export type ToolsMessage = typeof ToolsMessage.Type;

/** What the page tells its parent. */
export const ToolsEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** What a card says after an action: a success, or a refusal in plain words. */
export const ToolNotice = Schema.Struct({
  id: ToolId,
  tone: Schema.Literals(["success", "danger"]),
  text: Schema.String,
});

/** Decoded form of {@link ToolNotice}. */
export type ToolNotice = typeof ToolNotice.Type;

/** What the EJS choice says after a save. */
export const EjsNotice = UiSchema.TaggedEnum({
  Idle: {},
  Done: { text: Schema.String },
  Refused: { reason: Schema.String },
});

/** The Tools page's Model. The programs live in the query; this is what is going on. */
export const ToolsModel = Schema.Struct({
  /** Actions running, one per program at most: the server refuses a second one. */
  working: Schema.Array(Schema.Struct({ id: ToolId, action: ToolAction })),
  /** The last thing each card said, at most one per program. */
  notices: Schema.Array(ToolNotice),
  /** The update waiting for a yes, with whether to restart the running downloads after it. */
  confirming: Schema.NullOr(
    Schema.Struct({ id: ToolId, version: Schema.String, restart: Schema.Boolean }),
  ),
  /** The EJS runtime chosen but not saved; `null` while the saved one is shown. */
  ejsDraft: Schema.NullOr(EjsEngine),
  ejsNotice: EjsNotice,
});

/** Decoded form of {@link ToolsModel}. */
export type ToolsModel = typeof ToolsModel.Type;

/** The page's view builder, typed by its messages. */
export type H = Html.H<ToolsMessage>;
