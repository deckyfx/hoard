import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import type { ApiError } from "../../../domain/ApiError.ts";
import { field } from "../../../ui/form.ts";
import { button, buttonClass } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, HINT, INPUT } from "../../../ui/tokens.ts";
import { AppRoute } from "../../routes.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { panel, settingsLink, topBar, viewHeader } from "../../shell/Panel.ts";
import {
  GoBack,
  InstallPlugin,
  ReadPlugin,
  RefreshMarket,
  RemovePlugin,
  SwitchPlugin,
} from "../commands.ts";
import { ListMarket } from "../queries/ListMarket.ts";
import { ListPlugins } from "../queries/ListPlugins.ts";
import { PluginsApi } from "../services/PluginsApi.ts";
import { installDialog, removeDialog } from "../views/dialogs.ts";
import { marketCard } from "../views/MarketCard.ts";
import { pluginCard } from "../views/PluginCard.ts";
import { type H, PluginsEvents, PluginsMessage, PluginsModel } from "./model.ts";

/** A failed query that means the sign-in is gone. */
const lostSession = (result: AsyncResult.AsyncResult<unknown, ApiError>) =>
  Option.exists(AsyncResult.error(result), isSignedOut) ? PluginsMessage.LostSession() : undefined;

const EMPTY: PluginsModel = {
  address: "",
  addressError: null,
  reading: null,
  offer: null,
  installing: false,
  offerError: null,
  removing: null,
  changing: null,
  notice: null,
};

/** What Back and forward bring back: the address typed, and nothing in flight or on screen. */
export const restorePlugins = ({ address }: PluginsModel): PluginsModel => ({ ...EMPTY, address });

/** Whether something runs that another change would meet. */
const isBusy = ({ reading, installing, changing }: PluginsModel) =>
  reading !== null || installing || changing !== null;

/** What a query's failure says, or `null` while it did not fail without an answer to show. */
const problem = (result: AsyncResult.AsyncResult<unknown, ApiError>, fallback: string) =>
  Option.isNone(AsyncResult.value(result)) && AsyncResult.isFailure(result)
    ? Option.match(AsyncResult.error(result), {
        onNone: () => fallback,
        onSome: ({ reason }) => reason,
      })
    : null;

/** The address form, to focus its field when it is refused. */
const AddressFormRef = Html.ref("PluginAddressForm", "form");

/** The form that installs from any address. */
const addressForm = (h: H, model: PluginsModel) => {
  const headingId = h.id("from-address");
  return h.section
    .key("from-address")
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2
        .class("text-base font-semibold")
        .attr("id", headingId)
        .children("Install from an address"),
      h.form
        .ref(AddressFormRef)
        .class("mt-3")
        .attrs({ novalidate: "", "aria-labelledby": headingId })
        .on("submit", PluginsMessage.SubmittedAddress())
        .children(
          field(h, {
            name: "address",
            label: "GitHub address",
            hint: "A repository takes its newest release. For an older one, paste that release's own address.",
            error: model.addressError,
            errorRole: "alert",
            control: (wiring) =>
              h.div.class("flex flex-wrap gap-2 sm:flex-nowrap").children(
                h.input
                  .class(`${INPUT} min-w-0`)
                  .attrs({
                    ...wiring,
                    name: "address",
                    type: "text",
                    inputmode: "url",
                    required: "",
                    maxlength: "500",
                    autocomplete: "off",
                    autocapitalize: "none",
                    autocorrect: "off",
                    enterkeyhint: "go",
                    spellcheck: "false",
                    placeholder: "https://github.com/owner/plugin",
                  })
                  .value(model.address)
                  .on("input", ({ value }) => PluginsMessage.ChangedAddress({ value })),
                button(h, {
                  kind: "icon-text",
                  tone: "primary",
                  type: "submit",
                  label: "Continue",
                  busyLabel: "Reading…",
                  icon: "next",
                  busy: model.reading !== null && model.reading === model.address.trim(),
                  disabled: isBusy(model),
                }),
              ),
          }),
        ),
    );
};

/** Which of the two pages is shown. */
export const PluginsView = Schema.Literals(["installed", "market"]);

/**
 * The Plugins page and the Plugin market, without their Layers, for tests:
 * what is installed, or the curated list to install from. Both show a release
 * before anything of it is stored or run.
 */
export const PluginsPageNoDeps = Html.component({
  name: "Plugins",
  props: Schema.Struct({ view: PluginsView }),
  model: PluginsModel,
  message: PluginsMessage,
  events: PluginsEvents,
  queries: {
    plugins: { query: ListPlugins, args: () => ({}), onChange: lostSession },
    market: {
      query: ListMarket,
      // Asks GitHub, so only where it is shown.
      args: ({ props }) => (props.view === "market" ? {} : undefined),
      onChange: lostSession,
    },
  },
  restore: restorePlugins,
}).make({
  init: () => EMPTY,
  update: {
    LostSession: ($) => $.emit(PluginsEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(PluginsEvents.OpenedNavigation()),
    ChangedAddress: ($, { value }) => $.evolve({ address: () => value, addressError: () => null }),
    SubmittedAddress: ($) => {
      if (isBusy($.model)) return $.model;
      const address = $.model.address.trim();
      return address === ""
        ? $.evolve({
            addressError: () => "Paste the address of a plugin's GitHub repository.",
          }).run(FormFocusInvalid.make({ ref: AddressFormRef }))
        : $.evolve({
            reading: () => address,
            addressError: () => null,
            notice: () => null,
          }).run(ReadPlugin.make({ address }));
    },
    ClickedRead: ($, { source }) =>
      isBusy($.model)
        ? $.model
        : $.evolve({ reading: () => source, notice: () => null }).run(
            ReadPlugin.make({ address: source }),
          ),
    SucceededRead: ($, { preview }) =>
      preview.installed === preview.version
        ? $.evolve({
            reading: () => null,
            notice: () => ({
              tone: "info" as const,
              text: preview.latest
                ? `${preview.name} is up to date: ${preview.version} is the newest release.`
                : `${preview.name} ${preview.version} is installed already.`,
            }),
          })
        : $.evolve({ reading: () => null, offer: () => preview, offerError: () => null }),
    FailedRead: ($, { address, status, reason }) =>
      status === 401
        ? $.emit(PluginsEvents.LostSession())
        : // The typed address is told by its field; a card's by the page.
          $.props.view === "installed" && address === $.model.address.trim()
          ? $.evolve({ reading: () => null, addressError: () => reason }).run(
              FormFocusInvalid.make({ ref: AddressFormRef }),
            )
          : $.evolve({
              reading: () => null,
              notice: () => ({ tone: "danger" as const, text: reason }),
            }),
    ConfirmedInstall: ($) => {
      const { offer, installing } = $.model;
      return offer === null || installing
        ? $.model
        : $.evolve({ installing: () => true, offerError: () => null }).run(
            InstallPlugin.make({ source: offer.source, tag: offer.tag, digest: offer.digest }),
          );
    },
    // An install that runs goes on without the dialog, and is told on the page.
    ClosedInstallDialog: ($) =>
      $.model.offer === null ? $.model : $.evolve({ offer: () => null, offerError: () => null }),
    SucceededInstall: ($, { plugin }) =>
      $.evolve({
        installing: () => false,
        offer: () => null,
        address: () => "",
        notice: () => ({
          tone: "success" as const,
          text: plugin.enabled
            ? `${plugin.name} ${plugin.version} is installed, and used for downloads from its sites.`
            : `${plugin.name} ${plugin.version} is installed. It is still turned off.`,
        }),
      }),
    FailedInstall: ($, { status, reason }) =>
      status === 401
        ? $.emit(PluginsEvents.LostSession())
        : $.model.offer === null
          ? $.evolve({
              installing: () => false,
              notice: () => ({ tone: "danger" as const, text: reason }),
            })
          : $.evolve({ installing: () => false, offerError: () => reason }),
    ToggledPlugin: ($, { id, enabled }) =>
      isBusy($.model)
        ? $.model
        : $.evolve({
            changing: () => ({ id, action: "switch" as const }),
            notice: () => null,
          }).run(SwitchPlugin.make({ id, enabled })),
    ClickedGoBack: ($, { id }) =>
      isBusy($.model)
        ? $.model
        : $.evolve({
            changing: () => ({ id, action: "back" as const }),
            notice: () => null,
          }).run(GoBack.make({ id })),
    ClickedRemove: ($, { id, name }) => $.evolve({ removing: () => ({ id, name }) }),
    ClosedRemoveDialog: ($) =>
      $.model.removing === null ? $.model : $.evolve({ removing: () => null }),
    ConfirmedRemove: ($) => {
      const { removing } = $.model;
      return removing === null || isBusy($.model)
        ? $.model
        : $.evolve({
            removing: () => null,
            changing: () => ({ id: removing.id, action: "remove" as const }),
            notice: () => null,
          }).run(RemovePlugin.make(removing));
    },
    SucceededChange: ($, { text }) =>
      $.evolve({ changing: () => null, notice: () => ({ tone: "success" as const, text }) }),
    FailedChange: ($, { status, reason }) =>
      status === 401
        ? $.emit(PluginsEvents.LostSession())
        : $.evolve({
            changing: () => null,
            notice: () => ({ tone: "danger" as const, text: reason }),
          }),
    ClickedRefresh: ($) => $.evolve({ notice: () => null }).run(RefreshMarket.make()),
    SucceededRefresh: ($, { market }) =>
      $.evolve({
        notice: () =>
          market.current
            ? { tone: "success" as const, text: "This is the newest list." }
            : {
                tone: "danger" as const,
                text: "GitHub did not answer, so this is the list from before. Try again later.",
              },
      }),
    FailedRefresh: ($, { status, reason }) =>
      status === 401
        ? $.emit(PluginsEvents.LostSession())
        : $.evolve({ notice: () => ({ tone: "danger" as const, text: reason }) }),
  },
  head: ({ props }) => [Head.title(props.view === "market" ? "Plugin market" : "Plugins")],
  view: (h, model) => {
    const market = h.props.view === "market";
    const busy = isBusy(model);
    const plugins = AsyncResult.value(h.queries.plugins);
    const installed = Option.getOrElse(plugins, () => []);
    const curated = AsyncResult.value(h.queries.market);
    // The market needs both: without what is installed, "Install" may be wrong.
    const failure =
      problem(h.queries.plugins, "Can't list the plugins.") ??
      (market ? problem(h.queries.market, "Can't list the market.") : null);

    const installedCards = () =>
      installed.length === 0
        ? [
            h.div
              .key("none")
              .class(`${CARD} p-5`)
              .children(
                h.p.class("text-base font-semibold").children("No plugins yet"),
                h.p
                  .class(`mt-1 ${HINT}`)
                  .children(
                    "A plugin finds the video on a site whose player hides it. Most sites need none.",
                  ),
                h.a
                  .class(`${buttonClass("icon-text")} mt-4`)
                  .attr("href", AppRoute.PluginMarket.href())
                  .children(icon(h, "market", { size: "size-4.5" }), "Open the plugin market"),
              ),
          ]
        : installed.map((plugin) =>
            pluginCard(h, plugin, {
              action:
                model.changing?.id === plugin.id
                  ? model.changing.action
                  : model.reading !== null && model.reading === plugin.source
                    ? "read"
                    : null,
              busy,
            }),
          );

    const marketCards = () =>
      Option.match(curated, {
        onNone: () => [],
        onSome: (list) => [
          list.current
            ? null
            : Notice(h, "info")
                .key("old")
                .children(
                  "GitHub did not answer, so this may not be the newest list. Refresh asks again.",
                ),
          h.div
            .key("cards")
            .class("plugin-market")
            .children(
              list.plugins.map((plugin) =>
                marketCard(h, plugin, {
                  installed: installed.find(({ id }) => id === plugin.id)?.version ?? null,
                  reading: model.reading === plugin.source,
                  busy,
                }),
              ),
            ),
        ],
      });

    return panel(
      h,
      topBar(h, PluginsMessage.ClickedOpenNavigation(), settingsLink(h)),
      market
        ? viewHeader(
            h,
            "Plugin market",
            "Plugins picked by Hoard's makers.",
            button(h, {
              kind: "icon",
              key: "refresh-market",
              label: "Refresh the list",
              icon: "refresh",
              busy: h.isRunning(RefreshMarket),
              onClick: PluginsMessage.ClickedRefresh(),
            }),
          )
        : viewHeader(
            h,
            "Plugins",
            "Programs that find the video on sites Hoard can't read by itself.",
          ),
      h.div
        .class("list-scroller")
        .attrs({
          role: "region",
          "aria-label": market ? "Plugin market" : "Plugins",
          tabindex: "0",
        })
        .children(
          h.div.class("settings-grid").children(
            // Always in the page, so screen readers hear what appears in it.
            liveRegion(h, "status")
              .key("notice")
              .class("empty:hidden")
              .children(
                model.notice === null
                  ? null
                  : Notice(h, model.notice.tone).children(model.notice.text),
              ),
            ...(failure !== null
              ? [Notice(h, "danger", { announce: true }).key("failure").children(failure)]
              : Option.isNone(plugins) || (market && Option.isNone(curated))
                ? [h.div.key("waiting").children(waiting(h, "Loading plugins…"))]
                : market
                  ? marketCards()
                  : // The form first: a growing list must not push it down.
                    [addressForm(h, model), ...installedCards()]),
          ),
        ),
      installDialog(h, model),
      removeDialog(h, model.removing),
    );
  },
});

/** The Plugins page and the Plugin market with their Layers. The root provides the Eden client. */
export const PluginsPage = PluginsPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ListPlugins.layer,
      ListMarket.layer,
      ReadPlugin.layer,
      InstallPlugin.layer,
      SwitchPlugin.layer,
      GoBack.layer,
      RemovePlugin.layer,
      RefreshMarket.layer,
    ).pipe(Layer.provide(PluginsApi.layer)),
  ),
);
