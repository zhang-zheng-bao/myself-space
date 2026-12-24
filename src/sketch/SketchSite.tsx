import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MouseEvent } from "react";
import { createPortal, flushSync } from "react-dom";
import {
  ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight,
  Download, ExternalLink, FileText, Headphones, Image, Music2, Pause, Play, Repeat1,
  Search, SkipBack, SkipForward, X,
} from "lucide-react";
import type { MusicTrack, Poem, PortfolioData, SectionKey, SlideDeck, TreasureItem, Work, WorkLink } from "../types";
import { defaultHomeStats, defaultPageCopy } from "../types";
import SlidePlayer from "../components/SlidePlayer";
import { toolboxApps, toolboxCapabilities } from "../components/Toolbox";
import { toolUrl } from "../toolNavigation";
import { defaultCaseWorks } from "../caseStudies";
import Rough from "./Rough";
import "./sketch-site.css";
import "./sketch-portals.css";
import "@fontsource/caveat/400.css";
import "@fontsource/long-cang/400.css";
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "lxgw-wenkai-webfont/lxgwwenkai-bold.css";

type NavItem = { key: SectionKey; label: string; sub: string };
type LinkMeta = {
  ext: string;
  isAttachment: boolean;
  canPreview: boolean;
  previewUrl: string;
  label: string;
  displayName: string;
};
type Props = {
  data: PortfolioData;
  visibleNavItems: NavItem[];
  activeTab: SectionKey;
  onNavigate: (tab: SectionKey) => void;
  sectionShown: (tab: SectionKey) => boolean;
  heroMedia: ReactNode;
  themePicker: ReactNode;
  onDesk: (rect: DOMRect) => void;
  musicAutoplay: boolean | undefined;
  onAutoplaySettled: () => void;
  zhText: (text: string) => string;
  categoryLabel: (category: string) => string;
  isVideoWork: (work: Work) => boolean;
  poemToWork: (poem: Poem, index: number) => Work;
  getWorkLinkMeta: (link: WorkLink) => LinkMeta;
  contentIdentity: typeof import("../analytics-model").contentIdentity;
  videoIdentity: typeof import("../analytics-model").videoIdentity;
  casePageUrl: (pageUrl?: string) => string | null;
  workCategories: { key: string; label: string }[];
  renderPdfCover: (url: string) => ReactNode;
  renderFallbackPane: (tab: SectionKey) => ReactNode;
};

const SKETCH_PAGES: Record<SectionKey, { title: string; copy?: keyof typeof defaultPageCopy; quote?: string }> = {
  intro: { title: "关于我" },
  resume: { title: "个人简历", copy: "resume" },
  works: { title: "作品展示", copy: "works", quote: "“文章合为时而著，歌诗合为事而作。”作品因想法而生。" },
  cases: { title: "案例分析", copy: "cases", quote: "拆解优秀案例，记录画面、叙事与 Prompt 的设计思路。" },
  ai: { title: "AI专区", copy: "aiZone", quote: "“苟日新，日日新，又日新。”与 AI 共作，另辟一片试验田。" },
  toolbox: { title: "工具箱", copy: "toolbox" },
  prospects: { title: "应用技能", copy: "gallery", quote: "所学皆可施展。" },
  posts: { title: "图文分享", copy: "posts", quote: "“读万卷书，行万里路。”一图一记，分享所见所想。" },
  slides: { title: "演示文稿", copy: "slides", quote: "“工欲善其事，必先利其器。”把思考整理成一页页演示。" },
  treasures: { title: "我的珍藏", copy: "treasures" },
  poems: { title: "诗与惆怅", copy: "poems" },
  contact: { title: "联系方式", copy: "contact", quote: "“海内存知己，天涯若比邻。”愿在此处相逢。" },
};

const BLUE = "#1f55c9";

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
};

let bodyScrollLockCount = 0;
let bodyScrollLockOverflow = "";

function useBodyScrollLock() {
  useEffect(() => {
    if (bodyScrollLockCount === 0) bodyScrollLockOverflow = document.body.style.overflow;
    bodyScrollLockCount += 1;
    document.body.style.overflow = "hidden";
    return () => {
      bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
      if (bodyScrollLockCount === 0) {
        document.body.style.overflow = bodyScrollLockOverflow;
        bodyScrollLockOverflow = "";
      }
    };
  }, []);
}

function SketchSlidePlayer({ deck, onClose }: { deck: SlideDeck; onClose: () => void }) {
  useBodyScrollLock();
  return <SlidePlayer deck={deck} onClose={onClose} lockBodyScroll={false} />;
}

export default function SketchSite(props: Props) {
  const {
    data, visibleNavItems, activeTab, onNavigate, sectionShown, heroMedia, themePicker, onDesk,
    musicAutoplay, onAutoplaySettled, zhText, categoryLabel, isVideoWork, poemToWork,
    getWorkLinkMeta, contentIdentity, videoIdentity, casePageUrl, workCategories, renderPdfCover,
    renderFallbackPane,
  } = props;
  const pageRef = useRef<HTMLDivElement>(null);
  const leafHostRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const versoRef = useRef<HTMLDivElement>(null);
  const turnedPages = useRef<{ position: number; sheet: HTMLElement }[]>([]);
  const turning = useRef(false);
  const finishTurn = useRef<(() => void) | null>(null);
  const [journeyOpen, setJourneyOpen] = useState(false);
  const [selectedWork, setSelectedWork] = useState<{ work: Work; namespace: "works" | "poems" | "ai" } | null>(null);
  const [workImagePreview, setWorkImagePreview] = useState<{ images: string[]; index: number; work: Work; namespace: "works" | "poems" | "ai" } | null>(null);
  const [selectedSlide, setSelectedSlide] = useState<SlideDeck | null>(null);
  const [treasureIndex, setTreasureIndex] = useState<number | null>(null);

  const pageCopy = { ...defaultPageCopy, ...(data.profile.pageCopy || {}) };
  const musicTracks = useMemo(() => data.musicTracks || [], [data.musicTracks]);
  const works = useMemo(() => [
    ...(data.works || []),
    ...((data.profile.pageCopy?.poemList || []).map(poemToWork)),
  ], [data.works, data.profile.pageCopy?.poemList, poemToWork]);
  const poemWorkIds = useMemo(
    () => new Set((data.profile.pageCopy?.poemList || []).map((poem, index) => poemToWork(poem, index).id)),
    [data.profile.pageCopy?.poemList, poemToWork],
  );
  // 后台可以调整栏目顺序，但首页始终是第一页（位置 0），人物视频只跟着首页。
  const pagePosition = useCallback(
    (tab: SectionKey) => (tab === "intro" ? 0 : visibleNavItems.findIndex((item) => item.key === tab) + 1),
    [visibleNavItems],
  );
  const activePosition = pagePosition(activeTab);
  const position = activePosition + (journeyOpen ? .5 : 0);
  const positionRef = useRef(position);
  positionRef.current = position;

  // 左页：在首页时是人物视频，往后翻过去的纸留在上面，露出纸背。
  const syncVerso = useCallback(() => {
    const verso = versoRef.current;
    if (!verso) return;
    turnedPages.current = turnedPages.current.filter((item) => item.position < positionRef.current);
    const covered = positionRef.current > 0;
    verso.parentElement?.toggleAttribute("data-covered", covered);
    const top = turnedPages.current.at(-1);
    verso.replaceChildren(...(covered && top ? [top.sheet] : []));
  }, []);

  useLayoutEffect(() => {
    if (!turning.current) syncVerso();
  }, [position, syncVerso]);

  // 桌面端翻页：往后翻时旧页绕书脊盖到左页；往前翻时把左页的纸翻回来。
  const turnPage = useCallback((forward: boolean, apply: () => void) => {
    // 翻页途中再点别的标签：立刻翻完，再翻新的。
    finishTurn.current?.();
    const page = pageRef.current;
    const host = leafHostRef.current;
    const cover = versoRef.current?.parentElement;
    if (!page || !host || !cover) {
      apply();
      return;
    }
    const old = page.cloneNode(true) as HTMLElement;
    const oldPosition = positionRef.current;
    turning.current = true;
    flushSync(apply);
    if (forward) turnedPages.current.push({ position: oldPosition, sheet: old.cloneNode(true) as HTMLElement });
    if (window.matchMedia("(max-width: 820px), (prefers-reduced-motion: reduce)").matches) {
      turning.current = false;
      syncVerso();
      return;
    }
    if (!forward) syncVerso();
    cover.toggleAttribute("data-turning", true);

    const sheet = forward ? old : page.cloneNode(true) as HTMLElement;
    const face = (name: string, content: HTMLElement) => {
      const element = document.createElement("div");
      element.className = `sketch-leaf-face ${name}`;
      element.append(content, document.createElement("i"));
      return element;
    };
    const front = face("sketch-leaf-front", sheet);
    const back = face("sketch-leaf-back", sheet.cloneNode(true) as HTMLElement);
    const leaf = document.createElement("div");
    leaf.className = "sketch-leaf";
    leaf.append(front, back);
    host.replaceChildren(...(forward ? [leaf] : [old, leaf]));
    const timing: KeyframeAnimationOptions = {
      duration: 760,
      easing: "cubic-bezier(.4,.1,.4,.95)",
      direction: forward ? "normal" : "reverse",
      fill: "both",
    };
    front.lastElementChild?.animate([{ opacity: 0 }, { opacity: 1, offset: .5 }, { opacity: 1 }], timing);
    back.lastElementChild?.animate([{ opacity: 1 }, { opacity: 1, offset: .5 }, { opacity: 0 }], timing);
    const animation = leaf.animate([{ transform: "none" }, { transform: "rotateY(-180deg)" }], timing);
    const done = () => {
      if (finishTurn.current !== done) return;
      finishTurn.current = null;
      turning.current = false;
      if (forward) syncVerso();
      cover.toggleAttribute("data-turning", false);
      host.replaceChildren();
    };
    finishTurn.current = done;
    animation.finished.then(done, done);
  }, [syncVerso]);

  const navigate = useCallback((tab: SectionKey) => {
    if (tab === activeTab) {
      if (journeyOpen) turnPage(false, () => setJourneyOpen(false));
      return;
    }
    turnPage(pagePosition(tab) > activePosition, () => {
      setJourneyOpen(false);
      onNavigate(tab);
    });
  }, [activePosition, activeTab, journeyOpen, onNavigate, pagePosition, turnPage]);

  useEffect(() => {
    pageRef.current?.scrollTo({ top: 0, behavior: "instant" });
    window.scrollTo({ top: 0, behavior: "instant" });
    const nav = navRef.current;
    const current = nav?.querySelector<HTMLElement>("[aria-current]");
    if (nav && current) nav.scrollTo({ left: current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2, top: current.offsetTop - nav.offsetTop - (nav.clientHeight - current.offsetHeight) / 2, behavior: "smooth" });
  }, [activeTab, journeyOpen]);

  const selectHomeWork = (work: Work) => setSelectedWork({ work, namespace: poemWorkIds.has(work.id) ? "poems" : "works" });
  const requestDesk = (element: HTMLElement) => onDesk(element.getBoundingClientRect());

  return (
    <section className="sketch-site" data-page={activeTab}>
      <main className="sketch-book">
        <aside className="sketch-cover">
          <div className="sketch-photo">
            {heroMedia}
            <span className="sketch-dog-note" aria-hidden="true">
              <svg viewBox="0 0 40 60"><path d="M27 56 C 31 38, 25 20, 9 7" /><path d="M8 22 C 8 16, 7.5 11, 8 6 C 14 8, 19 8.5, 24 8" /></svg>
              小柴
            </span>
          </div>
          <div ref={versoRef} className="sketch-verso" aria-hidden="true" inert />
          <div className="sketch-cover-copy">
            <h1>{zhText(data.profile.name)}</h1>
            {data.profile.tagline ? <p>{zhText(data.profile.tagline)}</p> : null}
            <p>{zhText(data.profile.quote)}</p>
            <Cassette tracks={musicTracks} autoplay={musicAutoplay} onAutoplaySettled={onAutoplaySettled} zhText={zhText} />
          </div>
        </aside>

        <div ref={pageRef} className="sketch-page">
          {visibleNavItems.length === 0 ? (
            <div className="sketch-empty-state"><h3>站点正在整理中</h3><p>所有栏目都被隐藏了，暂时没有可以展示的内容。<br />进后台 /admin 的「模块管理」重新打开需要的栏目即可。</p></div>
          ) : (
            <SketchPage
              {...props}
              pageCopy={pageCopy}
              works={works}
              activeTab={activeTab}
              navigate={navigate}
              journeyOpen={journeyOpen}
              onJourney={(open) => turnPage(open, () => setJourneyOpen(open))}
              onSelectWork={selectHomeWork}
              onSelectAiWork={(work) => setSelectedWork({ work, namespace: "ai" })}
              onSelectSlide={setSelectedSlide}
              onSelectTreasure={setTreasureIndex}
              onCaseNavigate={(work) => {
                const url = casePageUrl(work.pageUrl);
                if (url) window.location.assign(url);
              }}
            />
          )}
        </div>
        <div className="sketch-gutter" aria-hidden="true" />
        <div ref={leafHostRef} className="sketch-leaf-host" aria-hidden="true" inert />

        <div className="sketch-side">
          <button type="button" className="sketch-brand" data-track="navigation:brand" onClick={() => navigate("intro")}>{zhText(data.profile.name)}</button>
          <div className="sketch-theme">{themePicker}</div>
          <nav ref={navRef} className="sketch-tabs" aria-label="主要导航">
            {visibleNavItems.map((item) => (
              <button key={item.key} type="button" data-track={`navigation:${item.key}`} aria-current={activeTab === item.key ? "page" : undefined} onClick={() => navigate(item.key)}>{item.label}</button>
            ))}
            <button type="button" data-track="navigation:desk" onClick={(event) => requestDesk(event.currentTarget)}>3D桌面</button>
          </nav>
        </div>
      </main>
      <footer className="sketch-footer">
        备案号：<a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">皖ICP备2026017545号</a>
      </footer>

      {selectedWork && (
        <SketchWorkModal
          work={selectedWork.work}
          namespace={selectedWork.namespace}
          onClose={() => setSelectedWork(null)}
          imagePreviewOpen={Boolean(workImagePreview)}
          onViewImages={(images, index) => setWorkImagePreview({ images, index, work: selectedWork.work, namespace: selectedWork.namespace })}
          {...props}
        />
      )}
      {workImagePreview && (
        <SketchImageLightbox
          images={workImagePreview.images}
          index={workImagePreview.index}
          onChange={(index) => setWorkImagePreview((current) => current ? { ...current, index } : current)}
          onClose={() => setWorkImagePreview(null)}
          alt={zhText(workImagePreview.work.title)}
          analyticsTitle={workImagePreview.work.title}
          analyticsKey={props.contentIdentity(workImagePreview.namespace, workImagePreview.work)}
        />
      )}
      {selectedSlide && <SketchSlidePlayer deck={selectedSlide} onClose={() => setSelectedSlide(null)} />}
      {treasureIndex !== null && (
        <TreasureLightbox items={data.treasures || []} index={treasureIndex} onChange={setTreasureIndex} onClose={() => setTreasureIndex(null)} contentIdentity={contentIdentity} />
      )}
    </section>
  );
}

function SketchPage(props: Props & {
  pageCopy: typeof defaultPageCopy;
  works: Work[];
  activeTab: SectionKey;
  navigate: (tab: SectionKey) => void;
  journeyOpen: boolean;
  onJourney: (open: boolean) => void;
  onSelectWork: (work: Work) => void;
  onSelectAiWork: (work: Work) => void;
  onSelectSlide: (deck: SlideDeck) => void;
  onSelectTreasure: (index: number) => void;
  onCaseNavigate: (work: Work) => void;
}) {
  const {
    data, pageCopy, works, activeTab, navigate, journeyOpen, onJourney, onSelectWork, onSelectAiWork,
    onSelectSlide, onSelectTreasure, onCaseNavigate, renderFallbackPane,
    categoryLabel, isVideoWork, workCategories, renderPdfCover, zhText, sectionShown,
  } = props;
  const page = SKETCH_PAGES[activeTab];
  const title = page.title;
  const description = page.copy ? pageCopy[page.copy] : "";

  if (activeTab === "intro") {
    const experiences = data.experiences || [];
    if (journeyOpen) {
      const skills = ["短视频运营", "内容策划", "AI工具应用", "原型图绘制", "数据分析", "文案写作"];
      return (
        <PageSheet title="大学四年" action={<button type="button" className="sketch-more" onClick={() => onJourney(false)}><ArrowLeft size={16} /> 返回</button>}>
          <div className="sketch-journey-full">
            {experiences.map((experience) => (
              <article key={experience.id}>
                <em>{zhText(experience.period)}</em>
                <h3>{zhText(experience.role)}<small>{zhText(experience.company)}</small></h3>
                <p>{highlightNumbers(zhText(experience.desc))}</p>
              </article>
            ))}
          </div>
          <h2 className="sketch-title sketch-title--sub">技能标签</h2>
          <div className="sketch-skills">
            {skills.map((skill, index) => (
              <Rough key={skill} shape={index % 2 ? "underline" : "ellipse"} seed={91 + index} stroke={index % 2 ? BLUE : undefined} className="sketch-skill">{skill}</Rough>
            ))}
          </div>
        </PageSheet>
      );
    }
    const homeStats = data.profile.pageCopy?.homeStats;
    const stats = [
      { ...defaultHomeStats.works, value: homeStats?.works?.value || `${Math.max(10, data.works.length)}+`, ...homeStats?.works },
      { ...defaultHomeStats.plays, ...homeStats?.plays },
      { ...defaultHomeStats.ai, ...homeStats?.ai },
    ];
    return (
      <article className="sketch-sheet sketch-home">
        <p className="sketch-intro-text">{zhText(data.profile.intro)}</p>
        <div className="sketch-stats">
          {stats.map((stat, index) => (
            <div key={stat.label} title={stat.detail}>
              {index === 1 ? <Rough shape="underline" seed={33} stroke={BLUE}><strong>{stat.value}</strong></Rough> : <strong>{stat.value}</strong>}
              <span>{stat.label}</span>
            </div>
          ))}
        </div>
        <Rule />
        <div className="sketch-heading">
          <h2 className="sketch-title">大学四年</h2>
          <button type="button" className="sketch-more" onClick={() => onJourney(true)}>看全文 <ArrowRight size={16} /></button>
        </div>
        <div className="sketch-journey">
          {experiences.slice(0, 3).map((experience) => (
            <button type="button" key={experience.id} onClick={() => onJourney(true)}>
              <em>{zhText(experience.period)}</em>
              <span><b>{zhText(experience.role)}</b><small>{zhText(journeySummary(experience.desc))}</small></span>
            </button>
          ))}
        </div>
        <Rule />
        <div className="sketch-heading">
          <h2 className="sketch-title">我的作品</h2>
          <button type="button" className="sketch-more" data-track="home:all-works" onClick={() => navigate("works")}>全部作品 <ArrowRight size={16} /></button>
        </div>
        <div className="sketch-works sketch-works--home">
          {works.slice(0, 4).map((work, index) => (
            <WorkCard key={`${work.id}-${index}`} work={work} index={index} categoryLabel={categoryLabel} isVideoWork={isVideoWork} onClick={() => onSelectWork(work)} compact />
          ))}
        </div>
      </article>
    );
  }

  if (activeTab === "works" || activeTab === "ai") {
    const items = activeTab === "works" ? works : data.profile.pageCopy?.aiWorks || [];
    return (
      <PageSheet title={title} quote={activeTab === "works" ? pageCopy.works : pageCopy.aiZone}>
        <WorkListing
          key={activeTab}
          items={items}
          categories={activeTab === "works" ? workCategories.filter((item) => item.key !== "all") : []}
          categoryLabel={categoryLabel}
          isVideoWork={isVideoWork}
          onSelect={activeTab === "works" ? onSelectWork : onSelectAiWork}
          emptyTitle={activeTab === "works" ? "暂无作品" : "暂无 AI 作品"}
          emptyDescription={activeTab === "works" ? "作品将在发布后展示。" : "请进入后台 /admin，在「AI 专区」中新增作品并保存。"}
        />
      </PageSheet>
    );
  }

  if (activeTab === "cases") {
    const items = data.profile.pageCopy?.caseWorks || defaultCaseWorks;
    return (
      <PageSheet title={title} quote={pageCopy.cases}>
        <WorkListing
          key={activeTab}
          items={items}
          categories={[]}
          categoryLabel={categoryLabel}
          isVideoWork={isVideoWork}
          onSelect={onCaseNavigate}
          emptyTitle="暂无案例"
          emptyDescription="案例将在发布后展示。"
        />
      </PageSheet>
    );
  }

  if (activeTab === "slides") {
    const decks = (data.profile.pageCopy?.slideList || []).filter((deck) => deck.pdfUrl || deck.fileUrl);
    return (
      <PageSheet title={title} quote={pageCopy.slides}>
        <div className="sketch-slides">
          {decks.map((deck, index) => (
            <button type="button" className="sketch-slide-card" key={deck.id} onClick={() => onSelectSlide(deck)} data-track={`slides:play:${deck.id}`}>
              <span className="sketch-card-media">{deck.cover ? <img src={deck.cover} alt="" /> : deck.pdfUrl ? renderPdfCover(deck.pdfUrl) : <FileText size={38} />}</span>
              <span className="sketch-slide-copy"><strong>{zhText(deck.title || "")}</strong><small>{zhText(deck.description || "把思考整理成一页页演示。")}</small><span className="sketch-more">打开{deck.pdfUrl ? " PDF " : " PPT "}演示 <ArrowRight size={15} /></span></span>
            </button>
          ))}
          {!decks.length && <EmptyState title="暂无演示文稿" description="演示文稿将在发布后展示。" />}
        </div>
      </PageSheet>
    );
  }

  if (activeTab === "treasures") {
    return (
      <TreasuresPage
        items={data.treasures || []}

        description={zhText(pageCopy.treasures)}
        onSelect={onSelectTreasure}
      />
    );
  }

  if (activeTab === "contact") {
    return <ContactPage data={data} description={zhText(pageCopy.contact)} />;
  }

  if (activeTab === "toolbox") {
    return <ToolboxPage description={zhText(pageCopy.toolbox)} />;
  }

  return (
    <PageSheet title={title} quote={page.quote || description}>
      <div className="sketch-fallback">{sectionShown(activeTab) ? renderFallbackPane(activeTab) : <EmptyState title="栏目暂不可见" description="请在后台重新开启此栏目。" />}</div>
    </PageSheet>
  );
}

function PageSheet({ title, quote, action, children }: { title: string; quote?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <article className="sketch-sheet">
      <div className="sketch-heading"><h1 className="sketch-title sketch-title--page">{title}</h1>{action}</div>
      {quote && <p className="sketch-lead">{quote}</p>}
      {children}
    </article>
  );
}

function Rule() {
  return <svg className="sketch-rule" viewBox="0 0 600 8" preserveAspectRatio="none" aria-hidden="true"><path d="M1 4 C 120 1, 260 7, 400 3 S 560 5, 599 3" /><path d="M2 5 C 150 7, 300 3, 430 6 S 550 3, 598 5" /></svg>;
}

function journeySummary(text: string) {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const facts = (line: string) => line.match(/\d+/g)?.length || 0;
  return lines.reduce((best, line) => facts(line) > facts(best) ? line : best, lines[0] || "");
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return <div className="sketch-empty-state"><h3>{title}</h3><p>{description}</p></div>;
}

function highlightNumbers(text: string) {
  const parts = text.split(/(\d+(?:\.\d+)?\s*(?:W\+?|万\+?|条|份|项|次|款|个|人|天|%|\+)?)/gi);
  return parts.map((part, index) => /^\d/.test(part)
    ? <span className="sketch-highlight" key={`${part}-${index}`}>{part}</span>
    : part);
}

function WorkListing({ items, categories, categoryLabel, isVideoWork, onSelect, emptyTitle, emptyDescription }: {
  key?: string;
  items: Work[];
  categories: { key: string; label: string }[];
  categoryLabel: (category: string) => string;
  isVideoWork: (work: Work) => boolean;
  onSelect: (work: Work) => void;
  emptyTitle: string;
  emptyDescription: string;
}) {
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const presentCategories = categories.length
    ? categories.filter((item) => items.some((work) => work.category === item.key))
    : Array.from(new Set(items.map((work) => work.category))).map((key) => ({ key, label: categoryLabel(key) }));
  const filtered = filter === "all" ? items : items.filter((work) => work.category === filter);
  const pageCount = Math.max(1, Math.ceil(filtered.length / 6));
  const visible = filtered.slice((page - 1) * 6, page * 6);
  useEffect(() => setPage(1), [filter, items]);

  return (
    <>
      <div className="sketch-filters" role="group" aria-label="作品分类">
        {[{ key: "all", label: "全部" }, ...presentCategories].map((item, index) => (
          <button type="button" key={item.key} data-track={`works:filter:${item.key}`} aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>
            <Rough shape="pill" seed={100 + index}>{item.label}</Rough>
          </button>
        ))}
      </div>
      {filtered.length > 0 ? (
        <>
          <div className="sketch-works">
            {visible.map((work, index) => <WorkCard key={work.id} work={work} index={(page - 1) * 6 + index} categoryLabel={categoryLabel} isVideoWork={isVideoWork} onClick={() => onSelect(work)} />)}
          </div>
          {pageCount > 1 && (
            <nav className="sketch-pagination" aria-label="作品分页">
              <button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1} aria-label="上一页"><ChevronLeft size={18} /></button>
              {Array.from({ length: pageCount }, (_, index) => index + 1).map((value) => (
                <button type="button" key={value} aria-current={page === value ? "page" : undefined} onClick={() => setPage(value)}>
                {page === value ? <Rough shape="circle" seed={401 + value} stroke={BLUE}>{value}</Rough> : value}
                </button>
              ))}
              <button type="button" onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={page >= pageCount} aria-label="下一页"><ChevronRight size={18} /></button>
            </nav>
          )}
        </>
      ) : <EmptyState title={emptyTitle} description={emptyDescription} />}
    </>
  );
}

function WorkCard({ work, index, categoryLabel, isVideoWork, onClick, compact = false }: {
  key?: string | number;
  work: Work;
  index: number;
  categoryLabel: (category: string) => string;
  isVideoWork: (work: Work) => boolean;
  onClick: () => void;
  compact?: boolean;
}) {
  const image = work.images?.[0];
  return (
    <button type="button" className={`sketch-work-card${compact ? " sketch-work-card--compact" : ""}`} onClick={onClick} data-track={`works:open:${work.id}`} data-index={index} aria-label={`查看${work.title}`}>
      <span className="sketch-card-media">
        {image ? <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="sketch-card-empty"><Image size={30} /></span>}
        {isVideoWork(work) && <span className="sketch-play-mark"><Play size={20} fill="currentColor" /></span>}
      </span>
      <strong>{work.title}</strong>
      {!compact && <small>{categoryLabel(work.category)}{work.description ? ` · ${work.description}` : ""}</small>}
    </button>
  );
}

function TreasuresPage({ items, description, onSelect }: { items: TreasureItem[]; description: string; onSelect: (index: number) => void }) {
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(items.length / 6));
  const visible = items.slice((page - 1) * 6, page * 6);
  useEffect(() => setPage(1), [items]);
  return (
    <PageSheet title="我的珍藏" quote={description}>
      <div className="sketch-treasure-wall">
        {visible.map((item, index) => (
          <button type="button" className="sketch-treasure-card" key={item.id} onClick={() => onSelect((page - 1) * 6 + index)} aria-label={`打开珍藏图片 ${index + 1}`}>
            <img src={item.imageUrl} alt={`珍藏图片 ${index + 1}`} loading="lazy" referrerPolicy="no-referrer" />
          </button>
        ))}
      </div>
      {pageCount > 1 && <nav className="sketch-pagination" aria-label="珍藏分页"><button type="button" onClick={() => setPage((n) => Math.max(1, n - 1))} disabled={page <= 1} aria-label="上一页"><ChevronLeft size={18} /></button>{Array.from({ length: pageCount }, (_, i) => i + 1).map((n) => <button type="button" key={n} aria-current={page === n ? "page" : undefined} onClick={() => setPage(n)}>{page === n ? <Rough shape="circle" seed={601 + n} stroke={BLUE}>{n}</Rough> : n}</button>)}<button type="button" onClick={() => setPage((n) => Math.min(pageCount, n + 1))} disabled={page >= pageCount} aria-label="下一页"><ChevronRight size={18} /></button></nav>}
      {!items.length && <EmptyState title="暂无珍藏" description="珍藏图片将在发布后展示。" />}
    </PageSheet>
  );
}

function ContactPage({ data, description }: { data: PortfolioData; description: string }) {
  const [copied, setCopied] = useState("");
  const fields = [
    { key: "wechat", label: "微信", value: data.contact?.wechat },
    { key: "qq", label: "QQ", value: data.contact?.qq },
    { key: "email", label: "电子邮箱", value: data.contact?.email },
    { key: "phone", label: "手机号码", value: data.contact?.phone },
    { key: "github", label: "GitHub", value: data.contact?.github },
  ].filter((field) => Boolean(field.value));
  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const input = document.createElement("textarea");
      input.value = value;
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.append(input);
      input.select();
      document.execCommand("copy");
      input.remove();
    }
    setCopied(key);
    window.setTimeout(() => setCopied((current) => current === key ? "" : current), 1400);
  };
  return (
    <PageSheet title="联系方式" quote={description}>
      <div className="sketch-letters">
        {fields.map((field) => {
          const value = String(field.value || "");
          const github = field.key === "github";
          const href = github ? (value.startsWith("http") ? value : `https://${value}`) : undefined;
          const content = <><strong>{field.label}</strong><span>{github ? value.replace(/^https?:\/\/|\/$/g, "") : value}</span><small>{github ? "打开链接 ↗" : copied === field.key ? "已复制" : "点击复制"}</small></>;
          return github
            ? <a key={field.key} className="sketch-letter" href={href} target="_blank" rel="noopener noreferrer">{content}</a>
            : <button key={field.key} type="button" className="sketch-letter" onClick={() => void copy(field.key, value)}>{content}</button>;
        })}
      </div>
    </PageSheet>
  );
}

function ToolboxPage({ description }: { description: string }) {
  const [category, setCategory] = useState("全部工具");
  const [query, setQuery] = useState("");
  const filtered = toolboxApps.filter((app) => (category === "全部工具" || app.category === category)
    && `${app.name}${app.description}${app.tags.join("")}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <PageSheet title="工具箱" quote={description}>
      <div className="sketch-tool-toolbar">
        <div className="sketch-tool-tabs" role="group" aria-label="工具分类">
          {["全部工具", "媒体处理", "创作辅助"].map((item, index) => <button type="button" key={item} aria-pressed={category === item} onClick={() => setCategory(item)}><Rough shape="pill" seed={501 + index} className="sketch-tool-chip">{item}{item === "全部工具" ? ` ${toolboxApps.length}` : ""}</Rough></button>)}
        </div>
        <Rough shape="pill" seed={504} className="sketch-tool-search-frame">
          <label className="sketch-tool-search"><Search size={17} /><input placeholder="搜索工具…" aria-label="搜索工具" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        </Rough>
      </div>
      <h2 className="sketch-title sketch-title--sub">精选应用</h2>
      {filtered.length ? (
        <>
          <div className="sketch-tool-grid">
            {filtered.map((app, index) => (
              <Rough key={app.id} shape="rect" seed={901 + index} className="sketch-tool-card-frame">
                <a className="sketch-tool-card" href={toolUrl(app.href, "toolbox")}><strong>{app.name}<small>预览版</small></strong><span>{app.tags.join(" · ")}</span></a>
              </Rough>
            ))}
            {!query && category === "全部工具" && (
              <Rough shape="rect" seed={904} dash className="sketch-tool-card-frame">
                <div className="sketch-tool-card sketch-tool-card--coming"><strong>＋ 更多工具</strong><span>陆续加入</span></div>
              </Rough>
            )}
          </div>
          <h2 className="sketch-title sketch-title--sub">探索工具能力</h2>
          <div className="sketch-tool-grid sketch-tool-grid--capabilities">
            {toolboxCapabilities.map((item, index) => (
              <Rough key={item.name} shape="rect" seed={1001 + index} className="sketch-tool-card-frame">
                <a className="sketch-tool-card" href={toolUrl(`/tools/wanchuang/index.html?${item.target}`, "toolbox")}><strong>{item.name}</strong><span>{item.detail}</span></a>
              </Rough>
            ))}
          </div>
        </>
      ) : (
        <div className="sketch-tool-empty"><Search size={26} /><h3>这里还没有匹配的工具</h3><p>换个关键词，或回到全部工具看看。</p><button type="button" onClick={() => { setQuery(""); setCategory("全部工具"); }}>查看全部工具 <ChevronRight size={15} /></button></div>
      )}
    </PageSheet>
  );
}

function Cassette({ tracks, autoplay, onAutoplaySettled, zhText }: { tracks: MusicTrack[]; autoplay: boolean | undefined; onAutoplaySettled: () => void; zhText: (text: string) => string }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const playerRef = useRef<HTMLDivElement>(null);
  const queueButtonRef = useRef<HTMLButtonElement>(null);
  const fadeFrame = useRef(0);
  const autoplayAttempted = useRef(false);
  const settled = useRef(false);
  const pendingPlay = useRef(false);
  const playlist = useMemo(() => tracks.filter((track) => track.audioUrl), [tracks]);
  const [trackIndex, setTrackIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [repeatOne, setRepeatOne] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const currentTrack = playlist[trackIndex] || null;

  const settleAutoplay = useCallback(() => {
    if (settled.current) return;
    settled.current = true;
    onAutoplaySettled();
  }, [onAutoplaySettled]);
  const fadeIn = useCallback((audio: HTMLAudioElement) => {
    cancelAnimationFrame(fadeFrame.current);
    const started = performance.now();
    const step = (now: number) => {
      if (audio.paused) { audio.volume = 1; return; }
      const progress = Math.min(1, (now - started) / 2200);
      audio.volume = progress * progress * (3 - 2 * progress);
      if (progress < 1) fadeFrame.current = requestAnimationFrame(step);
    };
    fadeFrame.current = requestAnimationFrame(step);
  }, []);
  const playIndex = useCallback((nextIndex: number) => {
    if (!playlist.length) return;
    const next = (nextIndex + playlist.length) % playlist.length;
    setBlocked(false);
    const audio = audioRef.current;
    if (next === trackIndex) {
      if (audio) {
        if (audio.ended) audio.currentTime = 0;
        void audio.play().then(() => setPlaying(true)).catch(() => { setPlaying(false); setBlocked(true); });
      }
      return;
    }
    pendingPlay.current = true;
    setTrackIndex(next);
  }, [playlist.length, trackIndex]);
  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (playing) { audio.pause(); setPlaying(false); return; }
    try { await audio.play(); setPlaying(true); setBlocked(false); }
    catch { setPlaying(false); setBlocked(true); }
  };
  const seek = (event: MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const time = ((event.clientX - rect.left) / rect.width) * duration;
    audio.currentTime = time;
    setCurrentTime(time);
  };

  useEffect(() => {
    setTrackIndex(0);
    setPlaying(false);
    setBlocked(false);
    setCurrentTime(0);
    setDuration(0);
    autoplayAttempted.current = false;
    settled.current = false;
  }, [tracks]);
  useEffect(() => () => cancelAnimationFrame(fadeFrame.current), []);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const shouldPlay = pendingPlay.current || playing;
    pendingPlay.current = false;
    audio.load();
    setCurrentTime(0);
    setDuration(0);
    if (shouldPlay && currentTrack) void audio.play().then(() => setPlaying(true)).catch(() => { setPlaying(false); setBlocked(true); });
  }, [trackIndex, currentTrack?.audioUrl]);
  useEffect(() => {
    const audio = audioRef.current;
    if (!autoplay || autoplayAttempted.current || !audio || !currentTrack || playlist.length === 0) return;
    autoplayAttempted.current = true;
    audio.volume = 0;
    audio.muted = false;
    void audio.play().then(() => { fadeIn(audio); setPlaying(true); setBlocked(false); }).catch(() => { setPlaying(false); setBlocked(true); audio.volume = 1; }).finally(settleAutoplay);
  }, [autoplay, currentTrack?.audioUrl, fadeIn, playlist.length, settleAutoplay]);
  useEffect(() => {
    if (!autoplay || !blocked || !currentTrack) return;
    const resume = () => {
      const audio = audioRef.current;
      if (!audio) return;
      audio.muted = false;
      audio.volume = 0;
      void audio.play().then(() => { fadeIn(audio); setPlaying(true); setBlocked(false); }).catch(() => setBlocked(true));
    };
    window.addEventListener("pointerdown", resume, { once: true });
    window.addEventListener("keydown", resume, { once: true });
    window.addEventListener("touchstart", resume, { once: true });
    return () => {
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("keydown", resume);
      window.removeEventListener("touchstart", resume);
    };
  }, [autoplay, blocked, currentTrack?.audioUrl, fadeIn]);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (!audio) return;
      setCurrentTime(audio.currentTime || 0);
      if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
    }, 80);
    return () => window.clearInterval(timer);
  }, [playing, currentTrack?.audioUrl]);
  useEffect(() => {
    const pauseForVideo = (event: Event) => {
      if (!(event.target instanceof HTMLVideoElement) || event.target.closest(".sketch-photo")) return;
      const audio = audioRef.current;
      if (!audio || audio.paused) return;
      audio.pause();
      setPlaying(false);
    };
    document.addEventListener("play", pauseForVideo, true);
    return () => document.removeEventListener("play", pauseForVideo, true);
  }, []);
  useEffect(() => {
    if (!queueOpen) return;
    const outside = (event: PointerEvent) => { if (!playerRef.current?.contains(event.target as Node)) setQueueOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setQueueOpen(false); queueButtonRef.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [queueOpen]);

  return (
    <div ref={playerRef} className={`sketch-cassette${playing ? " playing" : " paused"}`}>
      <audio
        ref={audioRef}
        src={currentTrack?.audioUrl || undefined}
        loop={repeatOne}
        preload="metadata"
        onEnded={() => playlist.length > 1 ? playIndex(trackIndex + 1) : setPlaying(false)}
        onError={() => { setPlaying(false); setBlocked(true); }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => { setCurrentTime(event.currentTarget.currentTime || 0); setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0); }}
        onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
      />
      <div className="sketch-cassette-main">
        <div className="sketch-track-meta"><strong>{zhText(currentTrack?.title || "") || "暂无音乐"}</strong><small>{currentTrack ? zhText(currentTrack.artist || "") || "未知作者" : "请在后台上传音频"}</small></div>
        {blocked && <button type="button" className="sketch-autoplay-hint" onClick={() => void togglePlay()}>浏览器限制自动播放，点击继续</button>}
        <div className="sketch-progress" role="slider" aria-label="音乐进度" aria-valuemin={0} aria-valuemax={duration || 0} aria-valuenow={currentTime} tabIndex={currentTrack ? 0 : -1} onClick={seek} onKeyDown={(event) => {
          if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
          const audio = audioRef.current;
          if (!audio) return;
          const delta = event.key === "ArrowRight" ? 5 : -5;
          audio.currentTime = clamp(audio.currentTime + delta, 0, duration || audio.currentTime + delta);
          setCurrentTime(audio.currentTime);
        }}><span style={{ width: `${duration ? (currentTime / duration) * 100 : 0}%` }} /></div>
        <div className="sketch-time"><span>{formatTime(currentTime)}</span><span>{formatTime(duration)}</span></div>
      </div>
      <div className="sketch-cassette-controls">
        <button type="button" data-track="music:previous" aria-label="上一首" disabled={playlist.length <= 1} onClick={() => playIndex(trackIndex - 1)}><SkipBack size={15} /></button>
        <button type="button" data-track="music:toggle" aria-label={playing ? "暂停音乐" : "播放音乐"} disabled={!currentTrack} onClick={() => void togglePlay()}>{playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}</button>
        <button type="button" data-track="music:next" aria-label="下一首" disabled={playlist.length <= 1} onClick={() => playIndex(trackIndex + 1)}><SkipForward size={15} /></button>
        <button ref={queueButtonRef} type="button" data-track="music:queue" aria-label="音乐列表" aria-expanded={queueOpen} onClick={() => setQueueOpen((open) => !open)}><Headphones size={16} /></button>
      </div>
      {queueOpen && <div className="sketch-playlist" role="dialog" aria-label="音乐列表">
        <div className="sketch-playlist-head"><strong>播放列表</strong><button type="button" aria-label="关闭播放列表" onClick={() => setQueueOpen(false)}><X size={15} /></button></div>
        <button type="button" className="sketch-repeat" aria-pressed={repeatOne} onClick={() => setRepeatOne((value) => !value)}><Repeat1 size={15} /> 单曲循环 <span>{repeatOne ? "开启" : "关闭"}</span></button>
        {playlist.map((track, index) => (
          <button type="button" key={track.id || index} data-track={`music:select:${track.id || index}`} className="sketch-playlist-track" data-current={index === trackIndex || undefined} onClick={() => { if (index === trackIndex) void togglePlay(); else playIndex(index); setQueueOpen(false); }}>
            <span>{index === trackIndex && playing ? <Music2 size={15} /> : <Play size={14} />}</span><span><strong>{zhText(track.title || "") || "未命名音轨"}</strong><small>{zhText(track.artist || "") || "未知作者"}</small></span><span>{index === trackIndex ? <Check size={14} /> : null}</span>
          </button>
        ))}
        {!playlist.length && <p className="sketch-playlist-empty">暂无音乐</p>}
      </div>}
    </div>
  );
}

function SketchWorkModal(props: Props & {
  work: Work;
  namespace: "works" | "poems" | "ai";
  onClose: () => void;
  imagePreviewOpen: boolean;
  onViewImages: (images: string[], index: number) => void;
}) {
  const { work, namespace, onClose, imagePreviewOpen, onViewImages, zhText, categoryLabel, getWorkLinkMeta, contentIdentity, videoIdentity } = props;
  const [imageIndex, setImageIndex] = useState(0);
  const [showingVideo, setShowingVideo] = useState(Boolean(work.videoUrl));
  const videoRef = useRef<HTMLVideoElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const images = work.images || [];
  const currentImage = images[imageIndex];
  useEffect(() => {
    setImageIndex(0);
    setShowingVideo(Boolean(work.videoUrl));
  }, [work.id, work.videoUrl]);
  useBodyScrollLock();
  useLayoutEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
    closeButtonRef.current?.focus();
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !imagePreviewOpen) onClose(); };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); };
  }, [imagePreviewOpen, onClose]);

  return createPortal(
    <div className="sketch-work-modal" data-analytics-kind="work" data-analytics-key={contentIdentity(namespace, work)} data-analytics-title={work.title} role="dialog" aria-modal="true" aria-label={`作品详情：${zhText(work.title)}`}>
      <button type="button" className="sketch-modal-backdrop" onClick={onClose} aria-label="关闭作品详情" />
      <article className="sketch-notebook">
        <div className="sketch-notebook-holes" aria-hidden="true"><i /><i /><i /><i /><i /></div>
        <button ref={closeButtonRef} type="button" className="sketch-modal-close" onClick={onClose} aria-label="关闭"><X size={20} /></button>
        <div className="sketch-modal-media-column">
          {work.videoUrl && (
            <>
              <span className="sketch-modal-eyebrow" hidden={!showingVideo}>在线放映 / VIDEO PLAYER</span>
              <video ref={videoRef} hidden={!showingVideo} data-analytics-key={videoIdentity(namespace, work)} data-analytics-title={work.title} src={work.videoUrl} poster={currentImage} controls playsInline />
            </>
          )}
          {!showingVideo && currentImage ? (
            <button type="button" className="sketch-modal-main-image-button" onClick={() => onViewImages(images, imageIndex)} aria-label={`放大查看${zhText(work.title)}图片`}>
              <img className="sketch-modal-main-image" src={currentImage} alt={zhText(work.title)} referrerPolicy="no-referrer" />
            </button>
          ) : !work.videoUrl && !currentImage ? <div className="sketch-modal-no-image"><Image size={38} /><span>暂无作品图片</span></div> : null}
          {(work.videoUrl || images.length > 1) && (
            <div className="sketch-modal-thumbnails">
              {work.videoUrl && (
                <button
                  type="button"
                  aria-label="查看视频"
                  aria-current={showingVideo ? "true" : undefined}
                  onClick={() => setShowingVideo(true)}
                  style={{ display: "flex", width: "100%", aspectRatio: "16 / 9", alignItems: "center", justifyContent: "center", gap: 5, padding: 0, color: "#24302c", fontFamily: "inherit", fontSize: 12 }}
                >
                  <Play size={14} fill="currentColor" />
                  视频
                </button>
              )}
              {images.map((image, index) => (
                <button
                  type="button"
                  key={`${image}-${index}`}
                  aria-label={`查看第 ${index + 1} 张图片`}
                  aria-current={!showingVideo && imageIndex === index ? "true" : undefined}
                  onClick={() => { videoRef.current?.pause(); setImageIndex(index); setShowingVideo(false); }}
                >
                  <img src={image} alt="" referrerPolicy="no-referrer" />
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="sketch-modal-copy">
          <div className="sketch-modal-heading"><span className="sketch-stamp">{categoryLabel(work.category)}</span><small>PROJECT DETAIL</small></div>
          <h2 className={work.category === "poetry" ? "poetry" : ""}>{zhText(work.title)}</h2>
          <div className={`sketch-modal-description${work.category === "poetry" ? " poetry" : ""}`}>
            {(work.description || "（这件作品还没有写说明）").split("\n").map((paragraph, index) => <p key={`${index}-${paragraph}`}>{zhText(paragraph)}</p>)}
          </div>
          {(work.tags || []).length > 0 && <div className="sketch-modal-tags"><span className="sketch-modal-eyebrow">技术与媒介 / TAGS</span><div>{work.tags.map((tag, index) => <Rough key={`${tag}-${index}`} shape="pill" seed={301 + index} className="sketch-modal-chip">#{zhText(tag)}</Rough>)}</div></div>}
          {(work.links || []).length > 0 && <div className="sketch-modal-links">
            <span className="sketch-modal-eyebrow">相关链接 / ATTACHMENTS</span>
            {work.links?.map((link, index) => {
              const meta = getWorkLinkMeta(link);
              if (!meta.isAttachment) {
                return <a key={`${link.url}-${index}`} href={link.url} target="_blank" rel="noopener noreferrer" className="sketch-modal-action"><span>{zhText(meta.label || link.label)}</span><ExternalLink size={14} /></a>;
              }
              return <div key={`${link.url}-${index}`} className="sketch-attachment">
                <FileText size={16} /><span className="sketch-attachment-name" title={meta.displayName}>{meta.displayName}</span>
                {meta.ext && <small>{meta.ext}</small>}
                {meta.canPreview && <a className="sketch-modal-action" href={meta.previewUrl} target="_blank" rel="noopener noreferrer">预览 <ExternalLink size={13} /></a>}
                <a className="sketch-modal-action" href={link.url} target="_blank" rel="noopener noreferrer" download><Download size={13} />下载</a>
              </div>;
            })}
          </div>}
        </div>
      </article>
    </div>,
    document.body,
  );
}

function TreasureLightbox({ items, index, onChange, onClose, contentIdentity }: { items: TreasureItem[]; index: number; onChange: (index: number | null) => void; onClose: () => void; contentIdentity: Props["contentIdentity"] }) {
  const active = items[index];
  if (!active) return null;
  return (
    <SketchImageLightbox
      images={items.map((item) => item.imageUrl)}
      index={index}
      onChange={(next) => onChange(next)}
      onClose={onClose}
      alt="珍藏图片"
      analyticsTitle="珍藏图片"
      analyticsKey={contentIdentity("treasures", active)}
    />
  );
}

function SketchImageLightbox({ images, index, onChange, onClose, alt, analyticsTitle, analyticsKey }: {
  images: string[];
  index: number;
  onChange: (index: number) => void;
  onClose: () => void;
  alt: string;
  analyticsTitle: string;
  analyticsKey: string;
}) {
  const active = images[index];
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const move = useCallback((step: number) => onChange((index + step + images.length) % images.length), [index, images.length, onChange]);
  useBodyScrollLock();
  useLayoutEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
    closeButtonRef.current?.focus();
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft") move(-1);
      if (event.key === "ArrowRight") move(1);
    };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); };
  }, [move, onClose]);
  if (!active) return null;
  return createPortal(
    <div className="sketch-lightbox" data-analytics-kind="work" data-analytics-key={analyticsKey} data-analytics-title={analyticsTitle} role="dialog" aria-modal="true">
      <button type="button" className="sketch-modal-backdrop" onClick={onClose} aria-label={`关闭${alt}`} />
      <button ref={closeButtonRef} type="button" className="sketch-modal-close" onClick={onClose} aria-label="关闭"><X size={20} /></button>
      <button type="button" className="sketch-lightbox-arrow sketch-lightbox-arrow--prev" onClick={() => move(-1)} aria-label="上一张图片"><ChevronLeft size={28} /></button>
      <figure className="sketch-lightbox-photo"><span className="sketch-tape sketch-card-tape" /><img src={active} alt={`${alt} ${index + 1}`} referrerPolicy="no-referrer" /><figcaption>{String(index + 1).padStart(2, "0")} / {String(images.length).padStart(2, "0")}</figcaption></figure>
      <button type="button" className="sketch-lightbox-arrow sketch-lightbox-arrow--next" onClick={() => move(1)} aria-label="下一张图片"><ChevronRight size={28} /></button>
    </div>,
    document.body,
  );
}
