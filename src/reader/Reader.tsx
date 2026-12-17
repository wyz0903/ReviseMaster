import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  AnnotationEditorType,
  AnnotationMode,
  GlobalWorkerOptions,
  getDocument,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  EventBus,
  FindState,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
  SpreadMode,
} from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Minus,
  MoveHorizontal,
  Plus,
  Scan,
  Search,
  X,
} from "lucide-react";
import "./reader.css";

GlobalWorkerOptions.workerSrc = workerUrl;
const files = import.meta.glob(
  "../../node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*.{bcmap,pfb,ttf,wasm}",
  {
    query: "?url",
    import: "default",
    eager: true,
  },
) as Record<string, string>;
const urls = new Map(
  Object.entries(files).map(([k, v]) => [k.split("/").pop()!, v]),
);
class LocalAssets {
  async fetch({ filename }: { filename: string }) {
    const url = urls.get(filename);
    if (!url) throw new Error("Missing PDF resource " + filename);
    const response = await fetch(url);
    if (!response.ok) throw new Error("Unreadable PDF resource " + filename);
    return new Uint8Array(await response.arrayBuffer());
  }
}
type Point = { page: number; x: number; y: number };
type Rect = Point & { width: number; height: number };
type Anchor = Point & { quote: string; rects: Rect[]; kind: "text" | "box" };
export type PdfJump = Partial<Point> & {
  origin: "outline" | "source" | "annotation";
  rects?: Rect[];
};
type Props = {
  pdf: Uint8Array;
  onSelect: (a: Anchor) => void;
  onEdit: (a: Anchor) => void;
  jump?: PdfJump | null;
  onPage?: (page: number, total: number) => void;
  initialPage?: number;
  outline?: { file: string; line: number; quote: string }[];
  onChapter?: (index: number) => void;
};

function headingKey(value: string) {
  return value
    .normalize("NFKC")
    .replace(/\\(?:textbf|emph|textit|textrm|textsc|mathrm|mathbf)\s*\{/g, "")
    .replace(/^\s*(abstract|摘要)\s*[:—–-].*$/i, "$1")
    .replace(
      /^\s*(?:[IVXLCDM]+\.|[A-Z]\.|(?:\d+\.)*\d+\.?|第[一二三四五六七八九十百\d]+[章节])\s+/,
      "",
    )
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
}

function chapterNames(quotes: string[]) {
  const names = new Map<string, number>();
  quotes.forEach((q, index) => {
    if (q === "标题") return;
    const aliases =
      q === "摘要"
        ? ["摘要", "Abstract"]
        : q === "参考文献"
          ? ["参考文献", "References", "Bibliography"]
          : [q];
    for (const alias of aliases) {
      const key = headingKey(alias);
      if (key && !names.has(key)) names.set(key, index);
    }
  });
  return names;
}

function hostPage(node: Node | null) {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest<HTMLElement>(".pdfViewer .page");
}
function point(
  page: HTMLElement,
  clientX: number,
  clientY: number,
  scale: number,
): Point {
  const rect = page.getBoundingClientRect();
  return {
    page: Number(page.dataset.pageNumber),
    x:
      Math.max(
        0,
        Math.min(page.clientWidth, clientX - rect.left - page.clientLeft),
      ) / scale,
    y:
      Math.max(
        0,
        Math.min(page.clientHeight, clientY - rect.top - page.clientTop),
      ) / scale,
  };
}
function scaled(viewer: PDFViewer) {
  return (viewer.currentScale * 96) / 72;
}
function makeRect(p: Point, q: Point): Rect {
  return {
    page: p.page,
    x: Math.min(p.x, q.x),
    y: Math.min(p.y, q.y),
    width: Math.abs(q.x - p.x),
    height: Math.abs(q.y - p.y),
  };
}
function boxed(r: Rect): Anchor {
  return {
    page: r.page,
    x: r.x + r.width / 2,
    y: r.y + r.height / 2,
    kind: "box",
    quote: "",
    rects: [r],
  };
}
function drawBox(el: HTMLElement, r: Rect, s: number) {
  Object.assign(el.style, {
    left: r.x * s + "px",
    top: r.y * s + "px",
    width: r.width * s + "px",
    height: r.height * s + "px",
  });
}

export default function Reader({
  pdf,
  onSelect,
  onEdit,
  onPage,
  jump,
  initialPage,
  outline,
  onChapter,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const view = useRef<PDFViewer | null>(null);
  const bus = useRef<EventBus | null>(null);
  const last = useRef({
    page: initialPage || 1,
    scale: "page-width",
    spread: false,
    offset: 0,
  });
  const callback = useRef(onPage);
  callback.current = onPage;
  const [current, setCurrent] = useState(initialPage || 1);
  const [pageText, setPageText] = useState(String(initialPage || 1));
  const [total, setTotal] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [spread, setSpread] = useState(false);
  const [boxing, setBoxing] = useState(false);
  const [search, setSearch] = useState(false);
  const [term, setTerm] = useState("");
  const [matches, setMatches] = useState("");
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const drag = useRef<{
    start: Point;
    page: HTMLElement;
    el: HTMLElement;
    pointerId: number;
  } | null>(null);
  const lastJump = useRef<Props["jump"]>(null);
  const manualPosition = useRef<number | null>(null);
  const chapterCallback = useRef(onChapter);
  chapterCallback.current = onChapter;
  const headings = JSON.stringify(outline?.map((item) => item.quote) ?? []);

  useEffect(() => {
    const container = host.current!;
    manualPosition.current = null;
    const abort = new AbortController();
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({
      eventBus,
      ignoreDestinationZoom: true,
    });
    linkService.externalLinkEnabled = false;
    const findController = new PDFFindController({
      eventBus,
      linkService,
      delay: 150,
    });
    const options = {
      container,
      eventBus,
      linkService,
      findController,
      abortSignal: abort.signal,
      annotationMode: AnnotationMode.ENABLE,
      annotationEditorMode: AnnotationEditorType.DISABLE,
      enableAutoLinking: false,
      enableSelectionRendering: false,
      minDurationToUpdateCanvas: 160,
    };
    const viewer = new PDFViewer(options);
    view.current = viewer;
    bus.current = eventBus;
    linkService.setViewer(viewer);
    eventBus.on("pagesinit", () => {
      if (abort.signal.aborted) return;
      const state = last.current;
      if (state.spread) viewer.spreadMode = SpreadMode.ODD;
      viewer.currentScaleValue = state.scale;
      viewer.currentPageNumber = Math.min(
        viewer.pagesCount,
        Math.max(1, state.page),
      );
      if (state.offset) container.scrollTop += state.offset * scaled(viewer);
      setCurrent(viewer.currentPageNumber);
      setPageText(String(viewer.currentPageNumber));
      setTotal(viewer.pagesCount);
      setZoom(Math.round(viewer.currentScale * 100));
      setReady(true);
      callback.current?.(viewer.currentPageNumber, viewer.pagesCount);
    });
    eventBus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      if (abort.signal.aborted) return;
      setCurrent(pageNumber);
      setPageText(String(pageNumber));
      last.current.page = pageNumber;
      callback.current?.(pageNumber, viewer.pagesCount);
    });
    eventBus.on(
      "scalechanging",
      ({ scale, presetValue }: { scale: number; presetValue?: string }) => {
        setZoom(Math.round(100 * scale));
        last.current.scale = presetValue ?? String(scale);
      },
    );
    const counts = ({
      matchesCount: m,
      state,
    }: {
      matchesCount: { total: number; current: number };
      state?: number;
    }) => {
      if (abort.signal.aborted) return;
      if (state === FindState.PENDING) setMatches("查找中");
      else if (state === FindState.NOT_FOUND) setMatches("无匹配");
      else if (m) setMatches(m.current + " / " + m.total);
    };
    eventBus.on("updatefindmatchescount", counts);
    eventBus.on("updatefindcontrolstate", counts);
    eventBus.on("pagerendered", ({ error }: { error?: Error }) => {
      if (error && !abort.signal.aborted) setError(error.message);
    });
    const resize = new ResizeObserver(() => {
      if (
        viewer.pagesCount &&
        container.clientWidth > 64 &&
        viewer.currentScaleValue === "page-width"
      )
        viewer.currentScaleValue = "page-width";
    });
    resize.observe(container);
    const task = getDocument({
      data: new Uint8Array(pdf),
      useWorkerFetch: false,
      BinaryDataFactory: LocalAssets,
      enableXfa: false,
      stopAtErrors: false,
      useSystemFonts: true,
    });
    setError("");
    setReady(false);
    task.promise
      .then((doc) => {
        if (abort.signal.aborted) return;
        linkService.setDocument(doc);
        viewer.setDocument(doc);
      })
      .catch((e: Error) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => {
      if (viewer.pagesCount) {
        const page = viewer.getPageView(viewer.currentPageNumber - 1)?.div;
        if (page)
          last.current.offset =
            (container.getBoundingClientRect().top -
              page.getBoundingClientRect().top) /
            scaled(viewer);
      }
      abort.abort();
      drag.current = null;
      resize.disconnect();
      viewer.setDocument(null);
      linkService.setDocument(null);
      view.current = null;
      bus.current = null;
      void task.destroy().catch(() => {});
    };
  }, [pdf]);

  useEffect(() => {
    const container = host.current!,
      viewer = view.current,
      events = bus.current;
    if (
      !ready ||
      !viewer ||
      !events ||
      !chapterCallback.current ||
      headings === "[]"
    )
      return;
    const names = chapterNames(JSON.parse(headings));
    const longest = Array.from(names.keys()).reduce(
      (n, key) => Math.max(n, key.length),
      0,
    );
    // Keep page-relative positions even when PDF.js discards offscreen layers.
    const marks = new Map<number, { page: number; fraction: number }>();
    let frame = 0;
    const update = () => {
      frame = 0;
      if (manualPosition.current !== null) {
        if (Math.abs(container.scrollTop - manualPosition.current) < 3) return;
        manualPosition.current = null;
      }
      let current = 0;
      if (container.scrollTop > 2) {
        const bottom =
          container.scrollTop + container.clientHeight >=
          container.scrollHeight - 2;
        const cursor =
          container.getBoundingClientRect().top +
          container.clientHeight * (bottom ? 1 : 0.32);
        const bounds = new Map<number, DOMRect>();
        for (const [index, mark] of marks) {
          const rect =
            bounds.get(mark.page) ??
            viewer.getPageView(mark.page - 1)?.div.getBoundingClientRect();
          if (!rect) continue;
          bounds.set(mark.page, rect);
          if (rect.top + rect.height * mark.fraction <= cursor)
            current = Math.max(current, index);
        }
      }
      chapterCallback.current?.(current);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const indexPage = ({ pageNumber }: { pageNumber: number }) => {
      const page = viewer.getPageView(pageNumber - 1)?.div as
        HTMLElement | undefined;
      if (!page) return;
      const spans = [
        ...page.querySelectorAll<HTMLElement>(
          ".textLayer span:not(.markedContent):not(.highlight)",
        ),
      ];
      const tokens = spans.map((el) => headingKey(el.textContent || ""));
      const rect = page.getBoundingClientRect();
      if (!rect.height) return;
      for (let i = 0; i < tokens.length; i++) {
        if (!tokens[i]) continue;
        let text = "";
        for (let j = i; j < Math.min(i + 12, tokens.length); j++) {
          text += tokens[j];
          if (text.length > longest) break;
          const index = names.get(text);
          if (index === undefined) continue;
          const existing = marks.get(index);
          if (existing && existing.page <= pageNumber) continue;
          const fraction =
            (spans[i].getBoundingClientRect().top - rect.top) / rect.height;
          if (fraction > 0.05 && fraction < 0.96)
            marks.set(index, { page: pageNumber, fraction });
        }
      }
      schedule();
    };
    events.on("textlayerrendered", indexPage);
    for (const page of container.querySelectorAll<HTMLElement>(
      ".page:has(.textLayer)",
    ))
      indexPage({ pageNumber: Number(page.dataset.pageNumber) });
    container.addEventListener("scroll", schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      events.off("textlayerrendered", indexPage);
      container.removeEventListener("scroll", schedule);
    };
  }, [headings, ready, pdf]);

  useEffect(() => {
    const viewer = view.current;
    if (
      !ready ||
      !viewer ||
      !viewer.pagesCount ||
      !jump?.page ||
      lastJump.current === jump
    )
      return;
    const page = viewer.getPageView(jump.page - 1)?.div as
      HTMLElement | undefined;
    if (!page) return;
    lastJump.current = jump;
    const s = scaled(viewer);
    const container = host.current!;
    if (jump.origin === "outline") {
      const selection = window.getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        container.contains(selection.anchorNode) &&
        container.contains(selection.focusNode)
      )
        selection.removeAllRanges();
    }
    const local = page.getBoundingClientRect(),
      bounds = container.getBoundingClientRect();
    container.scrollTop +=
      local.top -
      bounds.top +
      (jump.y != null ? jump.y * s - container.clientHeight * 0.32 : 0);
    manualPosition.current = container.scrollTop;
    if (jump.x != null && jump.y != null) {
      const x = jump.x * s;
      if (local.left + x < bounds.left || local.left + x > bounds.right)
        container.scrollLeft +=
          local.left - bounds.left + x - container.clientWidth * 0.5;
      // A chapter target is a scroll position, not a text range.
      if (jump.origin === "outline") return;
      const marks: HTMLElement[] = [];
      for (const rect of jump.rects ?? []) {
        const target = viewer.getPageView(rect.page - 1)?.div;
        if (!target) continue;
        const flash = document.createElement("span");
        flash.className = "rm-pdf-box";
        drawBox(flash, rect, s);
        target.append(flash);
        marks.push(flash);
      }
      if (!marks.length) {
        const flash = document.createElement("span");
        flash.className = "rm-sync-flash";
        Object.assign(flash.style, { left: x + "px", top: jump.y * s + "px" });
        page.append(flash);
        marks.push(flash);
      }
      const remove = () => marks.forEach((el) => el.remove());
      const timer = setTimeout(remove, 2200);
      return () => {
        clearTimeout(timer);
        remove();
      };
    }
  }, [jump, ready]);

  const find = useCallback(
    (again = false, back = false) => {
      if (!term) {
        bus.current?.dispatch("findbarclose", { source: host.current });
        return;
      }
      bus.current?.dispatch("find", {
        source: host.current,
        type: again ? "again" : "",
        query: term,
        phraseSearch: true,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: back,
        matchDiacritics: false,
      });
    },
    [term],
  );
  useEffect(() => {
    if (search && ready) find();
  }, [find, search, ready]);
  const cancelDrag = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.el.remove();
    if (host.current?.hasPointerCapture(d.pointerId))
      host.current.releasePointerCapture(d.pointerId);
  };
  const closeSearch = () => {
    bus.current?.dispatch("findbarclose", { source: host.current });
    setSearch(false);
    host.current?.focus({ preventScroll: true });
  };
  const openSearch = () => {
    cancelDrag();
    setBoxing(false);
    setSearch(true);
    searchInput.current?.select();
  };
  function handleSelection(e: ReactMouseEvent) {
    if (boxing || e.button !== 0 || e.detail > 1 || !view.current) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const first = hostPage(range.startContainer),
      end = hostPage(range.endContainer);
    if (
      !first ||
      !end ||
      !host.current!.contains(first) ||
      !host.current!.contains(end)
    )
      return;
    const quote = selection.toString().trim();
    if (!quote) return;
    const s = scaled(view.current);
    const rects: Rect[] = [];
    const pages = [
      ...host.current!.querySelectorAll<HTMLElement>(".pdfViewer .page"),
    ].filter((p) => range.intersectsNode(p));
    for (const rect of range.getClientRects()) {
      if (rect.width < 1 || rect.height < 1) continue;
      const page = pages.find((p) => {
        const b = p.getBoundingClientRect();
        return (
          rect.left >= b.left - 1 &&
          rect.right <= b.right + 1 &&
          rect.top >= b.top - 1 &&
          rect.bottom <= b.bottom + 1
        );
      });
      if (page)
        rects.push(
          makeRect(
            point(page, rect.left, rect.top, s),
            point(page, rect.right, rect.bottom, s),
          ),
        );
    }
    if (!rects.length) return;
    onSelect({ ...boxed(rects[0]), kind: "text", quote, rects });
  }
  function beginBox(e: ReactPointerEvent) {
    if (!boxing || !view.current || e.button !== 0 || drag.current) return;
    const page = hostPage(e.target as Element);
    if (!page) return;
    e.preventDefault();
    e.stopPropagation();
    const start = point(page, e.clientX, e.clientY, scaled(view.current));
    host.current!.querySelector(".rm-pdf-box")?.remove();
    const el = document.createElement("div");
    el.className = "rm-pdf-box";
    page.append(el);
    drag.current = { page, el, start, pointerId: e.pointerId };
    host.current!.setPointerCapture(e.pointerId);
  }
  function updateBox(e: ReactPointerEvent, done = false) {
    const d = drag.current;
    if (!d || !view.current || e.pointerId !== d.pointerId) return;
    const s = scaled(view.current);
    const rect = makeRect(d.start, point(d.page, e.clientX, e.clientY, s));
    drawBox(d.el, rect, s);
    if (done) {
      drag.current = null;
      if (rect.width >= 3 && rect.height >= 3) {
        onSelect(boxed(rect));
        setBoxing(false);
        setTimeout(() => d.el.remove(), 3000);
      } else d.el.remove();
    }
  }
  const goToPage = () => {
    const p = Number(pageText);
    if (view.current && Number.isInteger(p) && p > 0 && p <= total) {
      if (p !== current) view.current.currentPageNumber = p;
      setPageText(String(p));
    } else setPageText(String(current));
  };
  return (
    <section
      className="rm-reader"
      aria-label="PDF 阅读区"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (
          ready &&
          !e.shiftKey &&
          !e.altKey &&
          (e.ctrlKey || e.metaKey) &&
          e.key.toLowerCase() === "f"
        ) {
          e.preventDefault();
          e.stopPropagation();
          openSearch();
        }
        if (e.key === "Escape" && (search || boxing)) {
          e.preventDefault();
          e.stopPropagation();
          if (search) closeSearch();
          cancelDrag();
          setBoxing(false);
        }
      }}
    >
      <div className="rm-pdf-tools" role="toolbar" aria-label="PDF 工具">
        <button
          className="rm-pdf-step"
          title="上一页"
          aria-label="上一页"
          disabled={!ready || current <= 1}
          onClick={() => view.current?.previousPage()}
        >
          <ChevronLeft />
        </button>
        <input
          aria-label="页码"
          title="输入页码后按 Enter 跳转"
          inputMode="numeric"
          value={pageText}
          disabled={!ready}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setPageText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") host.current?.focus({ preventScroll: true });
            if (e.key === "Escape") setPageText(String(current));
          }}
          onBlur={goToPage}
        />
        <span className="rm-pdf-total">/ {total}</span>
        <button
          className="rm-pdf-step"
          title="下一页"
          aria-label="下一页"
          disabled={!ready || current >= total}
          onClick={() => view.current?.nextPage()}
        >
          <ChevronRight />
        </button>
        <i aria-hidden />
        <button
          title="缩小"
          aria-label="缩小"
          disabled={!ready || zoom <= 10}
          onClick={() => view.current?.decreaseScale()}
        >
          <Minus />
        </button>
        <button
          title="适合页宽"
          aria-label={"适合页宽，当前缩放 " + zoom + "%"}
          className="rm-zoom"
          disabled={!ready}
          onClick={() => {
            if (view.current) view.current.currentScaleValue = "page-width";
          }}
        >
          <MoveHorizontal />
          {zoom}%
        </button>
        <button
          title="放大"
          aria-label="放大"
          disabled={!ready || zoom >= 2500}
          onClick={() => view.current?.increaseScale()}
        >
          <Plus />
        </button>
        <i aria-hidden />
        <button
          title="双页显示"
          aria-label="双页显示"
          aria-pressed={spread}
          disabled={!ready}
          onClick={() => {
            const viewer = view.current;
            if (!viewer) return;
            last.current.spread = !spread;
            setSpread(!spread);
            viewer.spreadMode = spread ? SpreadMode.NONE : SpreadMode.ODD;
            viewer.currentScaleValue = "page-width";
          }}
        >
          <BookOpen />
        </button>
        <button
          title="查找 PDF 文字 (Ctrl+F)"
          aria-label="查找 PDF 文字"
          aria-pressed={search}
          disabled={!ready}
          onClick={search ? closeSearch : openSearch}
        >
          <Search />
        </button>
        <button
          title={boxing ? "取消框选 (Esc)" : "框选公式或图表"}
          aria-label="框选公式或图表"
          aria-pressed={boxing}
          disabled={!ready}
          onClick={() => {
            if (search) closeSearch();
            cancelDrag();
            setBoxing(!boxing);
            host.current?.focus({ preventScroll: true });
          }}
        >
          <Scan />
          <span>{boxing ? "取消" : "框选"}</span>
        </button>
      </div>
      <div className="rm-pdf-stage">
        {search && (
          <div className="rm-pdf-find" role="search" aria-label="PDF 内查找">
            <input
              ref={searchInput}
              aria-label="PDF 搜索"
              placeholder="查找 PDF 文字"
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && term && !e.nativeEvent.isComposing)
                  find(true, e.shiftKey);
              }}
            />
            <span role="status">{term && matches}</span>
            <button
              aria-label="上一匹配"
              title="上一匹配 (Shift+Enter)"
              disabled={!term}
              onClick={() => find(true, true)}
            >
              <ChevronUp />
            </button>
            <button
              aria-label="下一匹配"
              title="下一匹配 (Enter)"
              disabled={!term}
              onClick={() => find(true)}
            >
              <ChevronDown />
            </button>
            <button
              aria-label="关闭查找"
              title="关闭查找 (Esc)"
              onClick={closeSearch}
            >
              <X />
            </button>
          </div>
        )}
        {error && (
          <div className="rm-pdf-error" role="alert">
            PDF 加载失败 · {error}
          </div>
        )}
        <div
          ref={host}
          className={"rm-pdf-scroll" + (boxing ? " is-boxing" : "")}
          tabIndex={0}
          onMouseUp={handleSelection}
          onDoubleClick={(e) => {
            const page = hostPage(e.target as Node);
            if (page && view.current && !boxing)
              onEdit({
                ...point(page, e.clientX, e.clientY, scaled(view.current)),
                kind: "text",
                quote: window.getSelection()?.toString().trim() || "",
                rects: [],
              });
          }}
          onPointerDownCapture={beginBox}
          onPointerMove={(e) => updateBox(e)}
          onPointerUp={(e) => updateBox(e, true)}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
        >
          <div className="pdfViewer" />
        </div>
      </div>
    </section>
  );
}
