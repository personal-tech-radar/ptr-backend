import { ArticleMaterialType } from '../entities/article-analysis.entity';

export type RoutineReleaseInput = Pick<
  {
    materialType: ArticleMaterialType | null;
    releaseData: Record<string, unknown> | null;
    breakingChanges: boolean;
    securityData: Record<string, unknown> | null;
    protectContent: { evidence?: string[]; actions?: string[] } | null;
  },
  'materialType' | 'releaseData' | 'breakingChanges' | 'securityData' | 'protectContent'
>;

/** Keep routine-release filtering identical in analysis persistence and digest selection. */
export function isRoutineRelease(result: RoutineReleaseInput): boolean {
  const isRelease = result.materialType === ArticleMaterialType.RELEASE_NOTES || result.releaseData;
  return Boolean(
    isRelease &&
    !result.breakingChanges &&
    result.securityData == null &&
    !result.protectContent?.evidence?.length &&
    !result.protectContent?.actions?.length,
  );
}
