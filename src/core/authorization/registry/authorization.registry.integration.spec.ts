import { Test, TestingModule } from '@nestjs/testing';
import { OpenFgaClient } from '@openfga/sdk';
import { transformer } from '@openfga/syntax-transformer';
import fs from 'node:fs';
import path from 'node:path';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { FgaClientProvider } from '../fga.provider';
import { FgaService } from '../fga.service';
import { AuthorizationRegistry } from './authorization.registry';
import { AUTHORIZATION_ACTION as ACTION } from './registry.keys';

const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

/** Operations on more tuples than OpenFGA accepts in one write, on a real OpenFGA. */
describe('AuthorizationRegistry with many tuples (OpenFGA)', () => {
  let container: StartedTestContainer;
  let moduleRef: TestingModule;
  let registry: AuthorizationRegistry;
  let client: OpenFgaClient;
  let apiUrl: string;

  beforeAll(async () => {
    container = await new GenericContainer('openfga/openfga:v1.18.0')
      .withCommand(['run', '--datastore-engine', 'memory'])
      .withExposedPorts(8080)
      .withWaitStrategy(Wait.forHttp('/healthz', 8080))
      .start();
    const host = container.getHost() === 'localhost' ? '127.0.0.1' : container.getHost();
    apiUrl = `http://${host}:${container.getMappedPort(8080)}`;
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  });

  // One store per test
  beforeEach(async () => {
    const model = transformer.transformDSLToJSONObject(
      fs.readFileSync(path.resolve(__dirname, '../../../../openfga/model.fga'), 'utf8'),
    );
    const setup = new OpenFgaClient({ apiUrl });
    const { id: storeId } = await setup.createStore({ name: 'batches' });
    const { authorization_model_id } = await setup.writeAuthorizationModel(
      { schema_version: model.schema_version, type_definitions: model.type_definitions },
      { storeId },
    );
    process.env.FGA_API_URL = apiUrl;
    process.env.FGA_STORE_ID = storeId;
    process.env.FGA_MODEL_ID = authorization_model_id;

    client = new OpenFgaClient({ apiUrl, storeId });
    moduleRef = await Test.createTestingModule({
      providers: [FgaService, FgaClientProvider, AuthorizationRegistry],
    }).compile();
    registry = moduleRef.get(AuthorizationRegistry);
  });

  afterEach(async () => {
    await moduleRef?.close();
  });

  const tuples = async () => {
    const found: { user: string; relation: string; object: string }[] = [];
    let token: string | undefined;
    do {
      const page = await client.read({}, { continuationToken: token, pageSize: 100 });
      found.push(...page.tuples.map((t) => t.key));
      token = page.continuation_token || undefined;
    } while (token);
    return found;
  };

  it.each([100, 101, 250])('adds and removes %i websites of a team', async (n) => {
    const payload = { resourceId: 1, websiteIds: ids(n) };

    await registry.execute(ACTION.TEAM_ADD_WEBSITE, payload as never);
    expect(await tuples()).toHaveLength(n);

    await registry.execute(ACTION.TEAM_REMOVE_WEBSITE, payload as never);
    expect(await tuples()).toHaveLength(0);
  });

  it('adds and removes 101 members of a team', async () => {
    const payload = { resourceId: 1, userIds: ids(101) };

    await registry.execute(ACTION.TEAM_ADD_MEMBER, payload as never);
    expect(await tuples()).toHaveLength(101);

    await registry.execute(ACTION.TEAM_REMOVE_MEMBER, payload as never);
    expect(await tuples()).toHaveLength(0);
  });

  it('removes every access of a deleted team with many members and websites', async () => {
    const team = { resourceId: 1, userIds: ids(120), websiteIds: ids(130) };
    await registry.execute(ACTION.TEAM_CREATE, team as never);
    await registry.execute(ACTION.TEAM_ADD_MEMBER, team as never);
    await registry.execute(ACTION.TEAM_ADD_WEBSITE, team as never);
    expect(await tuples()).toHaveLength(252);

    await registry.execute(ACTION.TEAM_DELETE, team as never);

    expect(await tuples()).toHaveLength(0);
  });

  it('gives a user 150 websites, and changes the permission on all of them', async () => {
    const payload = { resourceId: 7, websiteIds: ids(150) };

    await registry.execute(ACTION.USER_ADD_WEBSITE, { ...payload, permission: 'viewer' } as never);
    await registry.execute(ACTION.USER_ADD_WEBSITE, { ...payload, permission: 'editor' } as never);

    const found = await tuples();
    expect(found).toHaveLength(150);
    expect(found.every((t) => t.relation === 'editor' && t.user === 'user:7')).toBe(true);
  });

  it('completes an interrupted operation when it is repeated', async () => {
    const payload = { resourceId: 1, websiteIds: ids(250) };
    await registry.execute(ACTION.TEAM_ADD_WEBSITE, { ...payload, websiteIds: ids(100) } as never);

    await registry.execute(ACTION.TEAM_ADD_WEBSITE, payload as never);
    expect(await tuples()).toHaveLength(250);

    await registry.execute(ACTION.TEAM_REMOVE_WEBSITE, {
      ...payload,
      websiteIds: ids(100),
    } as never);
    await registry.execute(ACTION.TEAM_REMOVE_WEBSITE, payload as never);
    expect(await tuples()).toHaveLength(0);
  });

  it('does nothing with an empty list', async () => {
    await registry.execute(ACTION.TEAM_ADD_WEBSITE, { resourceId: 1, websiteIds: [] } as never);
    await registry.execute(ACTION.TEAM_REMOVE_MEMBER, { resourceId: 1, userIds: [] } as never);

    expect(await tuples()).toHaveLength(0);
  });
});
