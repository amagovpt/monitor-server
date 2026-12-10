import { applyDecorators } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiBody,
} from '@nestjs/swagger';
import { CreateTeamDTO } from './dto/create-team.dto';
import { UpdateTeamDTO } from './dto/update-team.dto';
import { TeamDTO } from './dto/team.dto';
import { TeamPaginationResponse } from './dto/pagination-response.dto';

export const TeamDocs = {
  controller: () =>
    applyDecorators(
      ApiTags('Teams'),
      ApiBearerAuth(),
      ApiResponse({ status: 401, description: 'Unauthorized - Invalid or missing token.' }),
      ApiResponse({ status: 403, description: 'Forbidden - Insufficient permissions.' }),
      ApiResponse({ status: 500, description: 'Internal Server Error.' }),
    ),

  createTeam: () =>
    applyDecorators(
      ApiOperation({ summary: 'Create a new team' }),
      ApiBody({ type: CreateTeamDTO }),
      ApiResponse({ status: 201, type: TeamDTO, description: 'Team created successfully.' }),
      ApiResponse({ status: 400, description: 'Bad Request - Invalid payload.' }),
      ApiResponse({ status: 409, description: 'Conflict - Team name already exists.' }),
    ),

  getTeamById: () =>
    applyDecorators(
      ApiOperation({ summary: 'Get team by ID' }),
      ApiParam({ name: 'id', type: 'integer', required: true, description: 'Numerical team ID' }),
      ApiResponse({
        status: 200,
        type: TeamDTO,
        description: 'Team details returned successfully.',
      }),
      ApiResponse({ status: 400, description: 'Bad Request - Invalid team ID.' }),
      ApiResponse({ status: 404, description: 'Team not found.' }),
    ),

  updateTeam: () =>
    applyDecorators(
      ApiOperation({ summary: 'Rename a team' }),
      ApiParam({ name: 'id', type: 'integer', required: true, description: 'Target team ID' }),
      ApiBody({ type: UpdateTeamDTO }),
      ApiResponse({ status: 200, type: TeamDTO, description: 'Team updated successfully.' }),
      ApiResponse({ status: 400, description: 'Bad Request - Invalid team ID or payload.' }),
      ApiResponse({ status: 404, description: 'Team not found.' }),
      ApiResponse({ status: 409, description: 'Conflict - Team name already exists.' }),
    ),

  getAllTeams: () =>
    applyDecorators(
      ApiOperation({ summary: 'List all teams with pagination and filters' }),
      ApiResponse({
        status: 200,
        type: TeamPaginationResponse,
        description: 'Paginated list of teams returned successfully.',
      }),
      ApiResponse({ status: 400, description: 'Bad Request - Invalid query parameters.' }),
    ),

  deleteTeam: () =>
    applyDecorators(
      ApiOperation({ summary: 'Delete a team' }),
      ApiParam({ name: 'id', type: 'integer', required: true, description: 'Target team ID' }),
      ApiResponse({ status: 204, description: 'Team deleted successfully.' }),
      ApiResponse({ status: 400, description: 'Bad Request - Invalid team ID.' }),
      ApiResponse({ status: 404, description: 'Team not found.' }),
    ),
};
