import { Injectable } from '@nestjs/common';
import { DigestStats } from '../digest.types';
import { DigestDirection } from '../entities/digest-item.entity';
import { ProtectContent } from '../../ai-analysis/entities/article-analysis.entity';

export interface DigestEmailItem {
  title: string;
  displayHeadline?: string;
  affectedTechnology?: string | null;
  sourceName: string;
  shortSummary: string;
  whyItMatters?: string;
  protectContent?: ProtectContent | null;
  trackingUrl: string;
  originalUrl: string;
  openUrl: string;
  usefulUrl: string;
  notUsefulUrl: string;
  matchedInterests?: string[];
  saveUrl?: string;
  direction?: DigestDirection | null;
}

const FONT_STACK =
  "'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,'Liberation Mono','Courier New',monospace";
const COLORS = {
  background: '#1E1F22',
  surface: '#2D2E32',
  line: '#3A3B40',
  text: '#BCBEC3',
  muted: '#8E8F94',
  steel: '#A9B7C5',
  blue: '#57A8F5',
  green: '#6AAB73',
  orange: '#CE8E6D',
  purple: '#C87DBB',
  cyan: '#2DBBC5',
};

@Injectable()
export class EmailTemplateService {
  renderHtml(
    subject: string,
    intro: string,
    items: DigestEmailItem[],
    stats?: DigestStats,
    viewAllUrl?: string,
  ): string {
    const digestLabel = this.digestLabel(subject);
    const renderedItems = this.renderSectionsHtml(items);

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <meta name="color-scheme" content="dark">
  <meta name="supported-color-schemes" content="dark">
  <title>${escapeHtml(subject)}</title>
  <style>
    body { margin:0; padding:0; background:${COLORS.background}; color:${COLORS.text}; font-family:${FONT_STACK}; }
    a { color:${COLORS.blue}; }
  </style>
</head>
<body style="margin:0;padding:0;background:${COLORS.background};color:${COLORS.text};font-family:${FONT_STACK};">
  <div style="background:${COLORS.background};color:${COLORS.text};padding:40px 16px;box-sizing:border-box;min-height:100vh;">
    <div style="max-width:640px;margin:0 auto;">
      <div style="font-size:22px;font-weight:700;color:${COLORS.text};letter-spacing:-0.01em;margin-bottom:8px;">Personal Tech Radar<span>_</span></div>
      <div style="font-size:12px;color:${COLORS.cyan};margin-bottom:28px;">${escapeHtml(digestLabel)}</div>
      <div style="border-top:1px dashed ${COLORS.line};margin-bottom:28px;"></div>

      <p style="font-size:13.5px;line-height:1.85;color:${COLORS.muted};margin:0 0 36px;">${escapeHtml(intro)}</p>
      ${viewAllUrl ? this.renderCallToActionHtml(viewAllUrl) : ''}
      ${renderedItems}
      ${stats ? this.renderStatsHtml(stats) : ''}

      <footer style="border-top:1px dashed ${COLORS.line};padding-top:24px;margin-top:8px;font-size:11.5px;color:${COLORS.muted};text-align:center;line-height:1.8;">
        <span>Personal Tech Radar · © 2026</span><br>
        <a href="${escapeAttribute(this.settingsUrl())}" style="color:${COLORS.muted};">Manage or unsubscribe from digest emails</a>
      </footer>
    </div>
  </div>
</body>
</html>`;
  }

  renderText(
    subject: string,
    intro: string,
    items: DigestEmailItem[],
    stats?: DigestStats,
    viewAllUrl?: string,
  ): string {
    const lines: string[] = ['Personal Tech Radar', this.digestLabel(subject), '', intro, ''];
    if (viewAllUrl) lines.push(`View all: ${viewAllUrl}`, '');
    const groups = items.some((item) => item.direction)
      ? (
          [
            [DigestDirection.DISCOVER, 'Discover'],
            [DigestDirection.PROTECT, 'Protect'],
          ] as const
        ).map(([direction, heading]) => ({
          heading,
          items: items.filter((item) => item.direction === direction),
        }))
      : [{ heading: undefined, items }];
    for (const group of groups) {
      if (group.items.length === 0) continue;
      if (group.heading) lines.push(group.heading);
      for (const item of group.items) {
        lines.push(item.displayHeadline ?? item.title);
        lines.push(
          item.direction === DigestDirection.PROTECT
            ? `Source: ${item.sourceName}`
            : item.sourceName,
        );
        if (item.direction === DigestDirection.PROTECT && item.affectedTechnology) {
          lines.push(`Technology: ${item.affectedTechnology}`);
        }
        if (item.direction === DigestDirection.PROTECT && item.protectContent) {
          lines.push(`Protect: ${item.protectContent.summary}`);
          item.protectContent.evidence.forEach((value) => lines.push(`Evidence: ${value}`));
          item.protectContent.actions.forEach((value) => lines.push(`Action: ${value}`));
        } else {
          lines.push(item.shortSummary);
        }
        if (item.matchedInterests?.length)
          lines.push(`Topics: ${item.matchedInterests.join(', ')}`);
        lines.push(
          `Publication: ${item.trackingUrl}`,
          `Useful: ${item.usefulUrl}`,
          `Not useful: ${item.notUsefulUrl}`,
        );
        if (item.saveUrl) lines.push(`Save: ${item.saveUrl}`);
        lines.push('');
      }
    }
    if (stats) {
      const label = stats.windowHours >= 168 ? 'Last 7 days' : `Last ${stats.windowHours}h`;
      lines.push(
        `── Your radar · ${label} ──`,
        `Sources: ${stats.totalSourcesActive}/${stats.candidateSources} active/candidate`,
        `${stats.publicationsProcessed} articles collected`,
        `${stats.articlesAnalyzed} articles analyzed`,
        `${stats.publicationsIncluded} selected for your radar`,
        '',
      );
    }
    lines.push(
      '',
      'Manage or unsubscribe from digest emails:',
      this.settingsUrl(),
      '',
      'Personal Tech Radar',
    );
    return lines.join('\n');
  }

  private renderItemHtml(item: DigestEmailItem): string {
    return `
      <div style="margin-bottom:28px;padding-bottom:24px;border-bottom:1px dashed ${COLORS.line};">
        <a href="${escapeAttribute(item.trackingUrl)}" style="display:block;text-decoration:none;color:${COLORS.text};font-size:18px;font-weight:700;line-height:1.45;margin-bottom:6px;">${escapeHtml(item.displayHeadline ?? item.title)}</a>
        <div style="font-size:11.5px;color:${item.direction === DigestDirection.PROTECT ? COLORS.cyan : COLORS.purple};margin-bottom:8px;">${escapeHtml(item.direction === DigestDirection.PROTECT ? `Source: ${item.sourceName}` : item.sourceName)}</div>
        ${item.direction === DigestDirection.PROTECT && item.affectedTechnology ? `<div style="font-size:11.5px;color:${COLORS.cyan};margin:0 0 8px;">Technology: ${escapeHtml(item.affectedTechnology)}</div>` : ''}
        ${this.renderMainSummaryHtml(item)}
        ${item.direction === DigestDirection.PROTECT ? this.renderProtectDetailsHtml(item.protectContent) : ''}
        ${item.matchedInterests?.length ? `<div style="font-size:11.5px;color:${COLORS.cyan};margin:0 0 12px;">${escapeHtml(item.matchedInterests.join(' · '))}</div>` : ''}
        <div style="font-size:11.5px;line-height:1.8;margin-bottom:12px;">
          <a href="${escapeAttribute(item.trackingUrl)}" style="color:${COLORS.blue};word-break:break-all;">${escapeHtml(item.originalUrl)}</a>
        </div>
        <div style="font-size:11.5px;line-height:1.8;">
          <a href="${escapeAttribute(item.usefulUrl)}" style="color:${COLORS.green};text-decoration:none;border:1px solid ${COLORS.green};padding:6px 12px;margin:0 6px 6px 0;display:inline-block;">[+] Useful</a>
          <a href="${escapeAttribute(item.notUsefulUrl)}" style="color:${COLORS.muted};text-decoration:none;border:1px solid ${COLORS.line};padding:6px 12px;margin:0 6px 6px 0;display:inline-block;">[-] Not useful</a>
          ${item.saveUrl ? `<a href="${escapeAttribute(item.saveUrl)}" style="color:${COLORS.orange};text-decoration:none;border:1px solid ${COLORS.orange};padding:6px 12px;margin:0 6px 6px 0;display:inline-block;">[x] Save</a>` : ''}
        </div>
      </div>`;
  }

  private renderSectionsHtml(items: DigestEmailItem[]): string {
    if (!items.some((item) => item.direction)) {
      return items.map((item) => this.renderItemHtml(item)).join('');
    }
    const section = (direction: DigestDirection, title: string) => {
      const selected = items.filter((item) => item.direction === direction);
      if (selected.length === 0) return '';
      return `<h2 style="font-size:19px;line-height:1.4;color:${COLORS.cyan};margin:32px 0 18px;">${title}</h2>${selected.map((item) => this.renderItemHtml(item)).join('')}`;
    };
    return `${section(DigestDirection.DISCOVER, 'Discover')}${section(DigestDirection.PROTECT, 'Protect')}`;
  }

  private renderMainSummaryHtml(item: DigestEmailItem): string {
    const summary =
      item.direction === DigestDirection.PROTECT && item.protectContent?.summary
        ? item.protectContent.summary
        : item.shortSummary;
    return `<p style="font-size:13px;line-height:1.8;color:${COLORS.muted};margin:0 0 12px;">${escapeHtml(summary)}</p>`;
  }

  private renderProtectDetailsHtml(content?: ProtectContent | null): string {
    if (!content) return '';
    const list = (items: string[]) =>
      items.length
        ? `<ul style="margin:6px 0 12px;padding-left:22px;">${items.map((item) => `<li style="margin:4px 0;">${escapeHtml(item)}</li>`).join('')}</ul>`
        : '';
    return `<div style="font-size:12px;line-height:1.7;color:${COLORS.steel};margin:0 0 12px;"><strong>Evidence</strong>${list(content.evidence)}${content.actions.length ? `<strong>What to do</strong>${list(content.actions)}` : ''}</div>`;
  }

  private renderCallToActionHtml(viewAllUrl: string): string {
    return `<p style="margin:0 0 32px;"><a href="${escapeAttribute(viewAllUrl)}" style="display:inline-block;background:${COLORS.purple};color:${COLORS.background};font-size:13px;font-weight:700;text-decoration:none;padding:9px 14px;border:1px solid ${COLORS.purple};">View all on your radar</a></p>`;
  }

  private renderStatsHtml(stats: DigestStats): string {
    const label = stats.windowHours >= 168 ? 'Last 7 days' : `Last ${stats.windowHours}h`;
    const row = (value: number | string, labelText: string) =>
      `<div style="font-size:13px;line-height:2;"><span style="color:${COLORS.cyan};">${value}</span> ${labelText}</div>`;
    return `<div style="margin:8px 0 32px;color:${COLORS.text};">
      <div style="font-size:12px;color:${COLORS.muted};margin-bottom:12px;letter-spacing:0.04em;">Your radar · ${label}</div>
      ${row(`${stats.totalSourcesActive}/${stats.candidateSources}`, 'active/candidate sources')}
      ${row(stats.publicationsProcessed, 'articles collected')}
      ${row(stats.articlesAnalyzed, 'articles analyzed')}
      ${row(stats.publicationsIncluded, 'selected for your radar')}
    </div>`;
  }

  private digestLabel(subject: string): string {
    const match = subject.match(/^(Daily|Weekly) Digest \/ (\d{4}\.\d{2}\.\d{2})/i);
    return match
      ? `${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()} Digest · ${match[2]}`
      : subject;
  }

  private settingsUrl(): string {
    return `${(process.env.FRONT_APP_URL ?? '').replace(/\/$/, '')}/profile#digest-subscription`;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttribute(value: string): string {
  return escapeHtml(value);
}
