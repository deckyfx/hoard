/**
 * The icons of Hoard's pages, from Lucide (ISC licence). Each is imported by
 * name, so the bundle keeps only these. They draw as inline SVG in
 * `currentColor`, hidden from assistive technology: the control around an
 * icon carries the name.
 */
import type { Html } from "effect/ui/html";
import {
  ArrowRight,
  Ban,
  Check,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  KeyRound,
  Link,
  LoaderCircle,
  LogIn,
  LogOut,
  Pause,
  Play,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide";

/** One icon: SVG elements and their attributes, as Lucide ships them. */
export type IconNode = ReadonlyArray<
  readonly [tag: string, attributes: Readonly<Record<string, string | number | undefined>>]
>;

/** The icons in use, by what they mean here. */
export const ICONS = {
  add: Plus,
  alert: TriangleAlert,
  cancel: X,
  check: Check,
  close: X,
  copy: Copy,
  details: ChevronRight,
  download: Download,
  external: ExternalLink,
  file: File,
  hide: EyeOff,
  key: KeyRound,
  link: Link,
  loading: LoaderCircle,
  next: ArrowRight,
  pause: Pause,
  refresh: RefreshCw,
  resume: Play,
  retry: RotateCcw,
  revoke: Ban,
  save: Save,
  settings: Settings,
  show: Eye,
  signIn: LogIn,
  signOut: LogOut,
  test: PlugZap,
  verified: ShieldCheck,
} satisfies Readonly<Record<string, IconNode>>;

/** The name of an icon in {@link ICONS}. */
export type IconName = keyof typeof ICONS;

/** Draws one element of an icon. Lucide uses only these shapes and their geometry. */
const shape = <M>(h: Html.H<M>, [tag, attributes]: IconNode[number], key: string) => {
  const at = (name: string): string | undefined => {
    const value = attributes[name];
    return value === undefined ? undefined : String(value);
  };
  switch (tag) {
    case "circle":
      return h.circle.key(key).attrs({ cx: at("cx"), cy: at("cy"), r: at("r") });
    case "ellipse":
      return h.ellipse.key(key).attrs({ cx: at("cx"), cy: at("cy"), rx: at("rx"), ry: at("ry") });
    case "rect":
      return h.rect.key(key).attrs({
        x: at("x"),
        y: at("y"),
        width: at("width"),
        height: at("height"),
        rx: at("rx"),
        ry: at("ry"),
      });
    case "line":
      return h.line.key(key).attrs({ x1: at("x1"), y1: at("y1"), x2: at("x2"), y2: at("y2") });
    case "polyline":
      return h.polyline.key(key).attrs({ points: at("points") });
    case "polygon":
      return h.polygon.key(key).attrs({ points: at("points") });
    default:
      return h.path.key(key).attrs({ d: at("d") });
  }
};

/**
 * An icon, decorative, sized by `size` classes (1.25 rem unless given) and
 * coloured by the text around it. `spin` turns it, except for people who
 * prefer less motion.
 */
export const icon = <M>(
  h: Html.H<M>,
  name: IconName,
  { size = "size-5", spin = false }: { readonly size?: string; readonly spin?: boolean } = {},
) =>
  h.svg
    .class(`${size} shrink-0 ${spin ? "motion-safe:animate-spin" : ""}`)
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(ICONS[name].map((part, index) => shape(h, part, String(index))));
