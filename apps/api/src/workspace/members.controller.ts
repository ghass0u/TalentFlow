import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import {
  inviteMemberSchema,
  updateMemberRoleSchema,
  type InvitationDto,
  type InviteMemberInput,
  type MemberDto,
  type Role,
} from '@talentflow/shared';
import { Auth, RequestId, RequirePermission } from '../auth/decorators';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { MembersService } from './members.service';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => Errors.notFound() });

/**
 * Le tenant de l'URL doit être celui de la session : un identifiant d'un autre
 * tenant, même valide, renvoie 404 sans rien révéler (PRD §2.3).
 */
function assertTenant(auth: AuthContext, tenantId: string) {
  if (auth.tenantId !== tenantId) throw Errors.notFound();
}

@Controller('v1/tenants/:tenantId')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get('members')
  @RequirePermission('members.read')
  list(@Auth() auth: AuthContext, @Param('tenantId', uuid) tenantId: string): Promise<MemberDto[]> {
    assertTenant(auth, tenantId);
    return this.members.list(auth);
  }

  @Patch('members/:membershipId')
  @RequirePermission('members.update_role')
  changeRole(
    @Auth() auth: AuthContext,
    @Param('tenantId', uuid) tenantId: string,
    @Param('membershipId', uuid) membershipId: string,
    @Body(new ZodPipe(updateMemberRoleSchema)) body: { role: Role },
    @RequestId() requestId: string | null,
  ): Promise<MemberDto> {
    assertTenant(auth, tenantId);
    return this.members.changeRole(auth, membershipId, body.role, requestId);
  }

  @Post('members/:membershipId/disable')
  @HttpCode(200)
  @RequirePermission('members.disable')
  disable(
    @Auth() auth: AuthContext,
    @Param('tenantId', uuid) tenantId: string,
    @Param('membershipId', uuid) membershipId: string,
    @RequestId() requestId: string | null,
  ): Promise<MemberDto> {
    assertTenant(auth, tenantId);
    return this.members.disable(auth, membershipId, requestId);
  }

  @Post('members/:membershipId/enable')
  @HttpCode(200)
  @RequirePermission('members.disable')
  enable(
    @Auth() auth: AuthContext,
    @Param('tenantId', uuid) tenantId: string,
    @Param('membershipId', uuid) membershipId: string,
    @RequestId() requestId: string | null,
  ): Promise<MemberDto> {
    assertTenant(auth, tenantId);
    return this.members.enable(auth, membershipId, requestId);
  }

  @Get('invitations')
  @RequirePermission('members.invite')
  listInvitations(@Auth() auth: AuthContext, @Param('tenantId', uuid) tenantId: string): Promise<InvitationDto[]> {
    assertTenant(auth, tenantId);
    return this.members.listInvitations(auth);
  }

  @Post('invitations')
  @RequirePermission('members.invite')
  invite(
    @Auth() auth: AuthContext,
    @Param('tenantId', uuid) tenantId: string,
    @Body(new ZodPipe(inviteMemberSchema)) body: InviteMemberInput,
    @RequestId() requestId: string | null,
  ): Promise<InvitationDto> {
    assertTenant(auth, tenantId);
    return this.members.invite(auth, body, requestId);
  }

  @Post('invitations/:invitationId/resend')
  @HttpCode(200)
  @RequirePermission('members.invite')
  resend(
    @Auth() auth: AuthContext,
    @Param('tenantId', uuid) tenantId: string,
    @Param('invitationId', uuid) invitationId: string,
    @RequestId() requestId: string | null,
  ): Promise<InvitationDto> {
    assertTenant(auth, tenantId);
    return this.members.resendInvitation(auth, invitationId, requestId);
  }

  @Post('invitations/:invitationId/revoke')
  @HttpCode(204)
  @RequirePermission('members.invite')
  async revoke(
    @Auth() auth: AuthContext,
    @Param('tenantId', uuid) tenantId: string,
    @Param('invitationId', uuid) invitationId: string,
    @RequestId() requestId: string | null,
  ): Promise<void> {
    assertTenant(auth, tenantId);
    await this.members.revokeInvitation(auth, invitationId, requestId);
  }
}
