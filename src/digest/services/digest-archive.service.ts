import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CurrentUserPayload } from '../../auth/interfaces/current-user.interface';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { DigestArchive } from '../entities/digest-archive.entity';
import {
  DigestArchiveResponseDto,
  DigestArchiveSummaryDto,
  toDigestArchiveResponseDto,
  toDigestArchiveSummaryDto,
} from '../dto/digest-archive-response.dto';

@Injectable()
export class DigestArchiveService {
  constructor(
    @InjectRepository(DigestArchive) private readonly archiveRepo: Repository<DigestArchive>,
  ) {}

  async findAll(
    user: CurrentUserPayload,
    page = 1,
    limit = 20,
  ): Promise<PaginatedResponseDto<DigestArchiveSummaryDto>> {
    const [archives, total] = await this.archiveRepo.findAndCount({
      where: { userId: user.id },
      order: { sentAt: 'DESC', archivedAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return {
      data: archives.map(toDigestArchiveSummaryDto),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: string, user: CurrentUserPayload): Promise<DigestArchiveResponseDto> {
    const archive = await this.archiveRepo.findOne({ where: { id, userId: user.id } });
    if (!archive) throw new NotFoundException(`Digest archive ${id} not found`);
    return toDigestArchiveResponseDto(archive);
  }

  async findAllAdmin(page = 1, limit = 20): Promise<PaginatedResponseDto<DigestArchiveSummaryDto>> {
    const [archives, total] = await this.archiveRepo.findAndCount({
      order: { sentAt: 'DESC', archivedAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return {
      data: archives.map(toDigestArchiveSummaryDto),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOneAdmin(id: string): Promise<DigestArchiveResponseDto> {
    const archive = await this.archiveRepo.findOne({ where: { id } });
    if (!archive) throw new NotFoundException(`Digest archive ${id} not found`);
    return toDigestArchiveResponseDto(archive);
  }
}
