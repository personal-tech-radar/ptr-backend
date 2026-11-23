import { ApiProperty } from '@nestjs/swagger';

export class DigestArchiveSummaryDto {
  @ApiProperty() id: string;
  @ApiProperty() digestId: string;
  @ApiProperty() archiveVersion: number;
  @ApiProperty() type: string;
  @ApiProperty() periodKey: string;
  @ApiProperty() subject: string;
  @ApiProperty() sentAt: Date | null;
  @ApiProperty() itemCount: number;
}

export class DigestArchiveResponseDto extends DigestArchiveSummaryDto {
  @ApiProperty() userId: string | null;
  @ApiProperty() userEmail: string | null;
  @ApiProperty() userDisplayName: string | null;
  @ApiProperty() periodStart: Date;
  @ApiProperty() periodEnd: Date;
  @ApiProperty() intro: string;
  @ApiProperty() htmlBody: string;
  @ApiProperty() textBody: string;
  @ApiProperty() status: string;
  @ApiProperty() deliveryMode: string;
  @ApiProperty() actualRecipientEmail: string | null;
  @ApiProperty({ type: Object, nullable: true }) buildDebug: Record<string, unknown> | null;
  @ApiProperty({ type: Object, nullable: true })
  statisticsSnapshot: Record<string, unknown> | null;
  @ApiProperty({ type: [Object] }) items: Record<string, unknown>[];
  @ApiProperty({ type: [Object] }) streamPages: Record<string, unknown>[];
}

export function toDigestArchiveSummaryDto(
  archive: import('../entities/digest-archive.entity').DigestArchive,
): DigestArchiveSummaryDto {
  return {
    id: archive.id,
    digestId: archive.digestId,
    archiveVersion: archive.archiveVersion,
    type: archive.type,
    periodKey: archive.periodKey,
    subject: archive.subject,
    sentAt: archive.sentAt,
    itemCount: archive.items.length,
  };
}

export function toDigestArchiveResponseDto(
  archive: import('../entities/digest-archive.entity').DigestArchive,
): DigestArchiveResponseDto {
  return { ...toDigestArchiveSummaryDto(archive), ...archive };
}
