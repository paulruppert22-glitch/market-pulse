import { ArrowUpRight, Clock } from 'lucide-react';
import { fmtTimeAgo } from '../format';
import type { NewsItem } from '../types';

function sourceClass(source: string): string {
  const key = source.toLowerCase();
  if (key.includes('cnbc')) return 'cnbc';
  if (key.includes('marketwatch')) return 'mw';
  if (key.includes('yahoo')) return 'yahoo';
  if (key.includes('reuters')) return 'reuters';
  if (key.includes('bloomberg')) return 'bloomberg';
  return 'default';
}

interface NewsCardProps {
  item: NewsItem;
  showTicker?: boolean;
  showList?: boolean;
  compact?: boolean;
}

export function NewsCard({ item, showTicker = false, showList = false, compact = false }: NewsCardProps) {
  const initial = item.source?.trim().charAt(0).toUpperCase() || 'N';
  return (
    <a
      className={`news-card ${compact ? 'news-card-compact' : ''}`}
      href={item.link}
      target="_blank"
      rel="noopener noreferrer"
    >
      <div className="news-meta">
        <span className={`source-pill source-${sourceClass(item.source)}`}>
          <span className="source-initial">{initial}</span>
          {item.source}
        </span>
        <span className="news-time">
          <Clock size={12} aria-hidden="true" />
          {fmtTimeAgo(item.publishedAt)}
        </span>
        {showTicker && item.ticker && <span className="ticker-chip">{item.ticker}</span>}
        <span className="news-arrow" aria-hidden="true">
          <ArrowUpRight size={16} />
        </span>
      </div>
      {showList && item.watchlistName && (
        <div className="news-list-line">
          <span
            className={`news-list-tag ${item.listRank === 1 ? 'top' : ''}`}
            title={`Watchlist priority ${item.listRank ?? ''}: ${item.watchlistName}`}
          >
            {item.listRank ? <span className="news-list-rank">#{item.listRank}</span> : null}
            <span className="news-list-name">{item.watchlistName}</span>
          </span>
        </div>
      )}
      <h3 className="news-title">{item.title}</h3>
      {item.summary && <p className="news-summary">{item.summary}</p>}
    </a>
  );
}
