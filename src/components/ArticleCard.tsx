import { useState } from 'react';
import { ArrowUpRight, Atom } from 'lucide-react';
import type { ScienceStory } from '../data/stories';

interface ArticleCardProps {
  story: ScienceStory;
}

export function ArticleCard({ story }: ArticleCardProps) {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <article className="h-full">
      <a
        href={story.externalUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`${story.headline} — read on ${story.sourceName} (opens in a new tab)`}
        className="group flex h-full flex-col overflow-hidden rounded-[16px] bg-white shadow-[0_2px_14px_-4px_rgba(23,37,84,0.08)] transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-1 hover:shadow-[0_18px_36px_-14px_rgba(23,37,84,0.16)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F8FAFC]"
      >
        <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100">
          {imageFailed ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#172554] via-[#1E3A8A] to-[#2563EB] p-6 text-center text-white">
              <Atom className="h-10 w-10 text-blue-200" strokeWidth={1.5} aria-hidden="true" />
              <span className="max-w-[20ch] font-display text-sm font-medium leading-snug text-blue-50">
                {story.sourceName}
              </span>
            </div>
          ) : (
            <img
              src={story.image}
              alt={story.imageAlt}
              loading="eager"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
            />
          )}
        </div>

        <div className="flex flex-1 flex-col p-6 sm:p-7">
          <p className="text-[11px] font-semibold tracking-[0.12em] uppercase text-[#2563EB]">
            {story.category}
          </p>

          <h2 className="mt-3 text-balance text-[20px] font-bold leading-[1.3] tracking-[-0.015em] text-[#172554] transition-colors duration-200 group-hover:text-[#2563EB] sm:text-[21px]">
            {story.headline}
          </h2>

          <p className="mt-3.5 text-[15px] leading-[1.65] text-[#334155]">
            {story.description}
          </p>

          <div className="mt-auto pt-6">
            <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-4">
              <time
                dateTime={story.dateTime}
                className="text-[13px] font-medium tabular-nums text-[#64748B]"
              >
                {story.dateLabel}
              </time>

              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[13px] font-semibold text-[#172554] transition-colors duration-200 group-hover:text-[#2563EB]">
                Read More
                <ArrowUpRight
                  className="h-4 w-4 transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </span>
            </div>
          </div>
        </div>
      </a>
    </article>
  );
}
