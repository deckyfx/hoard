/**
 * The icons of Hoard's pages, from Lucide (ISC licence). Each is imported by
 * name, so the bundle keeps only these. They draw as inline SVG in
 * `currentColor`, hidden from assistive technology: the control around an
 * icon carries the name.
 */
import type { Html } from "effect/ui/html";
import {
  AppWindow,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpToLine,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleCheck,
  CircleDashed,
  CirclePause,
  CircleUser,
  CircleX,
  Clock,
  Copy,
  Disc3,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileMusic,
  FilePlay,
  FileText,
  FileType,
  Folder,
  FolderTree,
  Gamepad2,
  Gauge,
  GripVertical,
  Inbox,
  Info,
  KeyRound,
  LayoutGrid,
  ListChecks,
  Link,
  LoaderCircle,
  LogIn,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Pencil,
  Play,
  Plug,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SearchX,
  Settings,
  ShieldCheck,
  Star,
  Store,
  Sun,
  Trash2,
  TriangleAlert,
  Wrench,
  X,
} from "lucide";

/** One icon: SVG elements and their attributes, as Lucide ships them. */
export type IconNode = ReadonlyArray<
  readonly [tag: string, attributes: Readonly<Record<string, string | number | undefined>>]
>;

/** The icons in use, by what they mean here. */
export const ICONS = {
  about: Info,
  account: CircleUser,
  add: Plus,
  alert: TriangleAlert,
  all: LayoutGrid,
  /** The Categories settings page, and a download's category in its menu. */
  categories: FolderTree,
  check: Check,
  close: X,
  collapse: PanelLeftClose,
  copy: Copy,
  details: ChevronRight,
  done: CircleCheck,
  download: Download,
  downloading: ArrowDownToLine,
  /** The handle a waiting download is dragged by. */
  drag: GripVertical,
  edit: Pencil,
  empty: Inbox,
  expand: PanelLeftOpen,
  external: ExternalLink,
  failed: CircleX,
  file: File,
  /** A section's fold: points down while open, turned to point at the label while folded. */
  fold: ChevronDown,
  fileArchive: FileArchive,
  fileAudio: FileMusic,
  fileBook: BookOpen,
  fileCode: FileCode,
  fileDisc: Disc3,
  fileDocument: FileText,
  fileFont: FileType,
  fileGame: Gamepad2,
  fileImage: FileImage,
  fileProgram: AppWindow,
  filePackage: Package,
  fileVideo: FilePlay,
  folder: Folder,
  hide: EyeOff,
  key: KeyRound,
  limit: Gauge,
  link: Link,
  loading: LoaderCircle,
  /** The Plugin market. */
  market: Store,
  menu: Menu,
  more: Ellipsis,
  moveDown: ArrowDown,
  moveTop: ArrowUpToLine,
  moveUp: ArrowUp,
  back: ArrowLeft,
  next: ArrowRight,
  noMatch: SearchX,
  pause: Pause,
  paused: CirclePause,
  plugin: Plug,
  queued: Clock,
  refresh: RefreshCw,
  remove: Trash2,
  resume: Play,
  retry: RotateCcw,
  save: Save,
  search: Search,
  /** The extension's own settings page. */
  settings: Settings,
  select: ListChecks,
  show: Eye,
  signIn: LogIn,
  signOut: LogOut,
  sortAscending: ArrowUp,
  sortDescending: ArrowDown,
  sortable: ChevronsUpDown,
  star: Star,
  test: PlugZap,
  themeDark: Moon,
  themeLight: Sun,
  themeSystem: Monitor,
  /** The programs Hoard runs, on the Tools page. */
  tools: Wrench,
  unfinished: CircleDashed,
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
