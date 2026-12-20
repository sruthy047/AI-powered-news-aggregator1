import { NovaLogo } from './components/NovaLogo';
import { ArticleCard } from './components/ArticleCard';
import { SCIENCE_STORIES } from './data/stories';

export default function App() {
  return (
    <div className="flex min-h-screen flex-col bg-[#F8FAFC] text-[#334155]">
      <header className="w-full border-b border-slate-200/80 bg-[#F8FAFC]">
        <div className="mx-auto flex max-w-[1340px] items-center justify-between gap-6 px-6 py-5 sm:px-8 lg:px-12">
          <a
            href="#top"
            className="inline-flex shrink-0 items-center gap-3 whitespace-nowrap rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-4 focus-visible:ring-offset-[#F8FAFC]"
          >
            <NovaLogo className="h-9 w-9 shrink-0" />
            <span className="font-display text-[17px] font-bold tracking-[0.08em] text-[#172554]">
              NOVA SCIENCE
            </span>
          </a>
        </div>
      </header>

      <main
        id="top"
        className="mx-auto w-full max-w-[1340px] flex-1 px-6 pb-16 pt-12 sm:px-8 sm:pb-20 sm:pt-14 lg:px-12 lg:pb-24 lg:pt-16"
      >
        <section aria-labelledby="hero-heading" className="max-w-3xl text-left">
          <h1
            id="hero-heading"
            className="text-balance font-display text-[clamp(2rem,4vw,3.25rem)] font-bold leading-[1.1] tracking-[-0.028em] text-[#172554]"
          >
            Explore the Science Shaping Our Future
          </h1>
          <p className="mt-4 max-w-[60ch] text-[16px] leading-[1.65] text-[#64748B] sm:text-[18px]">
            Discover breakthroughs, emerging technologies and fascinating ideas transforming our understanding of the world.
          </p>
        </section>

        <section
          aria-label="Featured science stories"
          className="mt-10 grid grid-cols-1 gap-7 md:grid-cols-2 lg:mt-12 lg:grid-cols-3 lg:gap-8"
        >
          {SCIENCE_STORIES.map((story) => (
            <ArticleCard key={story.id} story={story} />
          ))}
        </section>
      </main>

      <footer className="mt-auto w-full border-t border-slate-200/80 bg-[#F8FAFC]">
        <div className="mx-auto flex max-w-[1340px] flex-col items-start justify-between gap-2 px-6 py-6 text-[13px] text-[#64748B] sm:flex-row sm:items-center sm:px-8 lg:px-12">
          <p className="font-medium text-[#172554]">© 2026 NOVA SCIENCE</p>
          <p>
            External links direct to NASA Science, ScienceDaily, and ESA.
          </p>
        </div>
      </footer>
    </div>
  );
}
