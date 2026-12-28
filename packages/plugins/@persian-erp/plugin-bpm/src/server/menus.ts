// The wizard «Connect to a menu» (STORY-100): puts a process in the menu of its own business, such as «خرید», with
// three pages of the modern client that show only this process: «New request» with its start card, «My requests» with
// its requests, and the inbox of the menu with its tasks. The pages are ordinary NocoBase pages with blocks of this
// plugin, so a page builder can move or change them afterwards.

import type { Context } from '@nocobase/actions';
import type { BelongsToManyRepository, Transaction } from '@nocobase/database';
import { randomBytes } from 'crypto';
import type { PluginBpmServer } from './plugin';
import { PROCESSES_COLLECTION } from './registry';

// The layout of the modern client, where a route made in the UI lands too (plugin-ui-layout).
const LAYOUT = 'admin-layout-model';

type Row = { get(name: string): any };

export interface MenuPage {
  key: 'new' | 'mine' | 'inbox';
  title: string;
  /** made: a new page; kept: the menu has this page for this process already. */
  result: 'made' | 'kept';
  routeId: unknown;
}

interface PageSpec {
  key: MenuPage['key'];
  title: string;
  icon: string;
  block: string;
  props: Record<string, unknown>;
  roles: string[];
}

/** A uid like NocoBase's own: 11 lowercase letters and digits. */
export const newUid = () =>
  Array.from(randomBytes(11), (byte) => 'abcdefghijklmnopqrstuvwxyz0123456789'[byte % 36]).join('');

interface FlowModelRepository {
  upsertModel(model: Record<string, unknown>, options: { transaction: Transaction }): Promise<unknown>;
}

export class BpmMenus {
  constructor(private bpm: PluginBpmServer) {}

  private get db() {
    return this.bpm.db;
  }

  private get layouts() {
    return !!this.db.getCollection('desktopRoutes')?.getField('uiLayouts');
  }

  /**
   * Connects the process of `processId` to the top menu titled `menu`, made when there is none. The new and mine pages
   * are for the roles that may start the process, the inbox for `inboxRoles` (the same roles when not given). A page
   * this process has in the menu already is kept; a page of the same title for another process gets the process's
   * title after it.
   */
  async connect(ctx: Context, values: { processId?: unknown; menu?: unknown; inboxRoles?: unknown }) {
    const process = values.processId
      ? ((await this.db
          .getRepository(PROCESSES_COLLECTION)
          .findOne({ filterByTk: values.processId as number, appends: ['startRoles'] })) as Row | null)
      : null;
    if (!process) ctx.throw(400, this.bpm.tr(ctx, 'Choose the process to connect'));
    const menu = typeof values.menu === 'string' ? values.menu.trim() : '';
    if (!menu) ctx.throw(400, this.bpm.tr(ctx, 'Enter the title of the menu'));
    const startRoles = ((process.get('startRoles') as Row[]) || []).map((role) => role.get('name') as string);
    const asked = Array.isArray(values.inboxRoles) ? values.inboxRoles.map(String) : startRoles;
    const known = asked.length
      ? ((await this.db.getRepository('roles').find({ filter: { name: { $in: asked } } })) as Row[])
      : [];
    const inboxRoles = known.map((role) => role.get('name') as string);
    const processId = process.get('id');
    const specs: PageSpec[] = [
      {
        key: 'new',
        title: this.bpm.tr(ctx, 'New request'),
        icon: 'PlusCircleOutlined',
        block: 'BpmStartBlockModel',
        props: { processId },
        roles: startRoles,
      },
      {
        key: 'mine',
        title: this.bpm.tr(ctx, 'My requests'),
        icon: 'FileSearchOutlined',
        block: 'BpmMyRequestsBlockModel',
        props: { processId },
        roles: startRoles,
      },
      {
        key: 'inbox',
        title: this.bpm.tr(ctx, '{{menu}} inbox', { menu }),
        icon: 'InboxOutlined',
        block: 'BpmTaskInboxBlockModel',
        props: { processKey: process.get('key'), builder: process.get('builder') },
        roles: inboxRoles,
      },
    ];

    const transaction = await this.db.sequelize.transaction();
    try {
      const routes = this.db.getRepository('desktopRoutes');
      let group = (await routes.findOne({
        filter: { type: 'group', title: menu, parentId: null },
        transaction,
      })) as Row | null;
      if (!group) {
        group = (await routes.create({
          values: {
            type: 'group',
            title: menu,
            icon: 'AppstoreOutlined',
            schemaUid: newUid(),
            ...(this.layouts ? { uiLayouts: [LAYOUT] } : {}),
          },
          transaction,
        })) as Row;
      }
      const children = (await routes.find({ filter: { parentId: group.get('id') }, transaction })) as Row[];
      const pages: MenuPage[] = [];
      for (const spec of specs) {
        const mine = children.find((child) => child.get('options')?.bpmPage === `${processId}:${spec.key}`);
        if (mine) {
          pages.push({ key: spec.key, title: mine.get('title'), result: 'kept', routeId: mine.get('id') });
          continue;
        }
        const title = children.some((child) => child.get('title') === spec.title)
          ? `${spec.title} (${process.get('title')})`
          : spec.title;
        const routeId = await this.page(group.get('id'), { ...spec, title }, `${processId}:${spec.key}`, transaction);
        pages.push({ key: spec.key, title, result: 'made', routeId });
      }
      // The roles see the menu and their pages; other roles keep what they had.
      for (const role of new Set([...startRoles, ...inboxRoles])) {
        const tk = [
          group.get('id'),
          ...pages.filter((page, i) => specs[i].roles.includes(role)).map((page) => page.routeId),
        ];
        await this.db.getRepository<BelongsToManyRepository>('roles.desktopRoutes', role).add({ tk, transaction });
      }
      await transaction.commit();
      return { menu, groupId: group.get('id'), pages };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  /** A page of the modern client with one block of this plugin; returns the id of its route. */
  private async page(parentId: unknown, spec: PageSpec, mark: string, transaction: Transaction) {
    const routes = this.db.getRepository('desktopRoutes');
    const layouts = this.layouts ? { uiLayouts: [LAYOUT] } : {};
    const pageUid = newUid();
    const tabUid = newUid();
    const route = (await routes.create({
      values: {
        type: 'flowPage',
        title: spec.title,
        icon: spec.icon,
        schemaUid: pageUid,
        menuSchemaUid: newUid(),
        enableTabs: false,
        displayTitle: true,
        hideInMenu: false,
        // How the wizard finds the page of a process again.
        options: { flowSurfaceMenuBindable: true, bpmPage: mark },
        parentId,
        ...layouts,
      },
      transaction,
    })) as Row;
    await routes.create({
      values: {
        type: 'tabs',
        title: spec.title,
        schemaUid: tabUid,
        tabSchemaName: newUid(),
        hidden: true,
        parentId: route.get('id'),
        ...layouts,
      },
      transaction,
    });
    const models = (this.db.getRepository('flowModels') as unknown) as FlowModelRepository;
    const general = { displayTitle: true, enableTabs: false, title: spec.title };
    await models.upsertModel(
      {
        uid: newUid(),
        parentId: pageUid,
        subKey: 'page',
        subType: 'object',
        use: 'RootPageModel',
        props: { ...general, routeId: route.get('id') },
        stepParams: { pageSettings: { general } },
      },
      { transaction },
    );
    const gridUid = newUid();
    const blockUid = newUid();
    const rows = { row1: [[blockUid]] };
    await models.upsertModel(
      {
        uid: gridUid,
        parentId: tabUid,
        subKey: 'grid',
        subType: 'object',
        use: 'BlockGridModel',
        props: { rowOrder: ['row1'], rows, sizes: { row1: [24] } },
        stepParams: { gridSettings: { grid: { rowOrder: ['row1'], rows, sizes: { row1: [24] } } } },
        subModels: {
          items: [
            {
              uid: blockUid,
              parentId: gridUid,
              subKey: 'items',
              subType: 'array',
              sortIndex: 1,
              use: spec.block,
              props: spec.props,
              stepParams: { cardSettings: { titleDescription: { title: spec.title } } },
            },
          ],
        },
      },
      { transaction },
    );
    return route.get('id');
  }
}

export default BpmMenus;
