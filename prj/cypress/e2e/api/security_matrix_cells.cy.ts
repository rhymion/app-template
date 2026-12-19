// Security matrix cells the generated specs do not cover in this app
// (app-generator docs/knowledge/security-test-matrix.md, `npm run check:security-matrix`):
//
// - location has no generated spec (x-generate.test: false), so its
//   permission-denied cells are tested here;
// - parent1 and maintenance_ticket: delete (REST and Server Action) and CSV
//   import across organizations.
//
// The same cells of `resource` are claimed in org_isolation.cy.ts and
// org_isolation_csv_import.cy.ts.
import { TEST_API_KEY, TEST_CREDENTIALS } from '../../support/test-credentials';
import {
  expectDeniedFor,
  seedActorFromOtherOrganization,
  seedActorWithoutRole,
} from '../../support/security_helpers';

beforeEach(() => {
  cy.task('db:reset');
  cy.task('db:seed');
  cy.task('db:grantAllPermissions');
  Cypress.session.clearAllSavedSessions();
  cy.clearCookies();
});

describe('Security matrix: location, actor without the permission (403)', () => {
  const BASE = '/api/location';

  function createLocation(name: string) {
    return cy
      .request({ method: 'POST', url: BASE, headers: { 'X-API-Key': TEST_API_KEY }, body: { name } })
      .then((res) => {
        expect(res.status).to.eq(201);
        return cy.wrap(res.body.id as string);
      });
  }

  it('reads: list, detail, options and export are refused', () => {
    // security-cell: entity=location operation=list case=permission_denied
    // security-cell: entity=location operation=detail case=permission_denied
    // security-cell: entity=location operation=options case=permission_denied
    // security-cell: entity=location operation=export case=permission_denied
    createLocation('Denied Read').then((id) => {
      seedActorWithoutRole('location').then((actor) => {
        const reads: [string, string][] = [
          ['list', BASE],
          ['detail', `${BASE}/${id}`],
          ['options', `${BASE}/options`],
          ['export', `${BASE}/export`],
        ];
        reads.forEach(([operation, url]) => {
          expectDeniedFor({
            cell: { entity: 'location', operation, case: 'permission_denied' },
            status: 403,
            actor,
            request: { method: 'GET', url },
          });
        });
      });
    });
  });

  it('creates: single and bulk are refused and write nothing', () => {
    // security-cell: entity=location operation=create case=permission_denied
    // security-cell: entity=location operation=bulk_create case=permission_denied
    const body = { name: 'Denied Create' };
    seedActorWithoutRole('location').then((actor) => {
      expectDeniedFor({
        cell: { entity: 'location', operation: 'create', case: 'permission_denied' },
        status: 403,
        actor,
        request: { method: 'POST', url: BASE, body },
        persistence: { model: 'location', where: body },
      });
      expectDeniedFor({
        cell: { entity: 'location', operation: 'bulk_create', case: 'permission_denied' },
        status: 403,
        actor,
        request: { method: 'POST', url: `${BASE}/bulk`, body: [body] },
        persistence: { model: 'location', where: body },
      });
    });
  });

  it('updates: single and bulk are refused and change nothing', () => {
    // security-cell: entity=location operation=update case=permission_denied
    // security-cell: entity=location operation=bulk_update case=permission_denied
    createLocation('Denied Update').then((id) => {
      seedActorWithoutRole('location').then((actor) => {
        expectDeniedFor({
          cell: { entity: 'location', operation: 'update', case: 'permission_denied' },
          status: 403,
          actor,
          request: { method: 'PUT', url: `${BASE}/${id}`, body: { name: 'Overwritten' } },
          persistence: { model: 'location', where: { id } },
        });
        expectDeniedFor({
          cell: { entity: 'location', operation: 'bulk_update', case: 'permission_denied' },
          status: 403,
          actor,
          request: { method: 'PUT', url: `${BASE}/bulk`, body: [{ id, name: 'Overwritten' }] },
          persistence: { model: 'location', where: { id } },
        });
      });
    });
  });
});

describe('Security matrix: delete and import across organizations (404)', () => {
  it('parent1: REST delete of a row of another organization is hidden and deletes nothing', () => {
    // security-cell: entity=parent1 operation=delete case=cross_org
    cy.task<{ id: string }[]>('db:populateParent1', 1).then(([row]) => {
      seedActorFromOtherOrganization('parent1', row.id).then(({ actor, targetId }) => {
        expectDeniedFor({
          cell: { entity: 'parent1', operation: 'delete', case: 'cross_org' },
          status: 404,
          actor,
          request: { method: 'DELETE', url: `/api/parent1/${targetId}` },
          persistence: { model: 'parent1', where: { id: targetId } },
        });
      });
    });
  });

  it('maintenance_ticket: REST delete of a row of another organization is hidden and deletes nothing', () => {
    // security-cell: entity=maintenance_ticket operation=delete case=cross_org
    cy.task<{ id: string }[]>('db:populateMaintenanceTicket', 1).then(([row]) => {
      seedActorFromOtherOrganization('maintenance_ticket', row.id).then(({ actor, targetId }) => {
        expectDeniedFor({
          cell: { entity: 'maintenance_ticket', operation: 'delete', case: 'cross_org' },
          status: 404,
          actor,
          request: { method: 'DELETE', url: `/api/maintenance_ticket/${targetId}` },
          persistence: { model: 'maintenance_ticket', where: { id: targetId } },
        });
      });
    });
  });

  // The import answers 200 with one error per refused row, so the denial is the
  // row's NOT_FOUND, not the response status.
  it('parent1: a CSV row naming another organization is refused and creates nothing', () => {
    // security-cell: entity=parent1 operation=import case=cross_org
    const name = 'Foreign Org Parent1';
    cy.task<{ orgB: { id: string } }>('db:createCrossOrgScenario', { entityName: 'parent1' }).then(({ orgB }) => {
      cy.request({ url: `/api/organization/${orgB.id}`, headers: { 'X-API-Key': TEST_API_KEY } }).then((org) => {
        cy.login(TEST_CREDENTIALS.email, TEST_CREDENTIALS.password);
        cy.request({
          method: 'POST',
          url: '/api/parent1/import',
          body: {
            csv: `name,organization_name,price,due_date\n${name},${org.body.name},100,2026-12-31T00:00:00.000Z\n`,
            dryRun: true,
          },
        }).then((res) => {
          expect(res.body.summary.succeeded, JSON.stringify(res.body)).to.eq(0);
          expect(res.body.summary.failed).to.eq(1);
          expect(res.body.errors[0].code).to.eq('NOT_FOUND');
        });
        cy.task('security:snapshot', { model: 'parent1', where: { name } }).should('deep.equal', []);
      });
    });
  });
});

// The list page's Server Action has no URL of its own: capture the request the
// page sends for a legitimate delete (without letting it reach the server), then
// replay it as a user outside the row's organization. See org_isolation.cy.ts.
describe('Security matrix: Server Action delete across organizations', () => {
  type Captured = { headers: Record<string, string>; body: string };

  function replay(entity: string, captured: Captured) {
    return cy.request({
      method: 'POST',
      url: `/en/${entity}`,
      headers: {
        'next-action': captured.headers['next-action'],
        'content-type': captured.headers['content-type'],
        accept: 'text/x-component',
      },
      body: captured.body,
      failOnStatusCode: false,
    });
  }

  function loginAs(email: string) {
    Cypress.session.clearAllSavedSessions();
    cy.clearCookies();
    cy.visit('/en/');
    cy.login(email, TEST_CREDENTIALS.password);
  }

  function checkActionDelete(entity: string, populateTask: string) {
    cy.task<{ id: string; organization_id: string | null }[]>(populateTask, 1).then(([row]) => {
      expect(row.organization_id, 'the row belongs to an organization').to.be.a('string');
      const captured: Captured[] = [];
      cy.intercept('POST', `**/en/${entity}`, (req) => {
        captured.push({ headers: req.headers as Record<string, string>, body: req.body });
        req.reply({ statusCode: 200, headers: { 'content-type': 'text/x-component' }, body: '' });
      }).as('deleteCall');

      loginAs(TEST_CREDENTIALS.email);
      cy.visit(`/en/${entity}`);
      cy.get('.MuiDataGrid-row').should('have.length', 1);
      cy.get('input[type="checkbox"]').eq(1).click({ force: true });
      cy.get('button[aria-label="Delete Selected"]').first().click();
      cy.get('div[role="dialog"]').find('button').contains('Delete').first().click();
      cy.wait('@deleteCall');

      const persistence = { model: entity, where: { id: row.id } };
      cy.task<unknown[]>('security:snapshot', persistence).then((before) => {
        expect(before).to.have.length(1);
        cy.task<string>('db:createSessionUserWithPermission', {
          entityName: entity,
          flags: { create: true, read: true, update: true, delete: true, import: true },
          label: 'other_org',
        }).then((email) => {
          loginAs(email);
          cy.then(() => replay(entity, captured[0]));
          cy.task('security:snapshot', persistence).should('deep.equal', before);

          // Control: the same request from a member of the organization deletes
          // the row, so the refusal above was not a malformed replay.
          loginAs(TEST_CREDENTIALS.email);
          cy.then(() => replay(entity, captured[0]));
          cy.task('security:snapshot', persistence).should('deep.equal', []);
        });
      });
    });
  }

  it('parent1: a non-member replay deletes nothing', () => {
    // security-cell: entity=parent1 operation=action_delete case=cross_org
    // The plain populate task leaves organization_id null, and such a row is open
    // to every organization by design; the Full one sets it.
    checkActionDelete('parent1', 'db:populateParent1Full');
  });

  it('maintenance_ticket: a non-member replay deletes nothing', () => {
    // security-cell: entity=maintenance_ticket operation=action_delete case=cross_org
    checkActionDelete('maintenance_ticket', 'db:populateMaintenanceTicket');
  });
});
