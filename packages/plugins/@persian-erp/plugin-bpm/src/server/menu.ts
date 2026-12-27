import type { Transaction } from 'sequelize';
import type { PluginBpmServer } from './plugin';

// The «Processes» menu of STORY-096: a top menu group with a modern page for each part of the process platform, made
// once when the plugin is installed. They are ordinary routes and pages, so an administrator moves, renames or deletes
// them like any other menu afterwards; the plugin never makes them again on its own.

export const MENU_GROUP_UID = 'bpmprocesses';
/** The layout of routes made in the admin interface (plugin-ui-layout), as plugin-modules uses it. */
const DEFAULT_LAYOUT = 'admin-layout-model';
/** A role with one of these snippets manages processes, as it may read and change bpmProcesses. */
const MANAGER_SNIPPETS = ['pm.*', 'pm.bpm'];

type Row = { get(name: string): any };

export interface MenuSection {
  key: string;
  /** English text, translated into the language of the install. */
  title: string;
  icon: string;
  /** Every role sees it; the rest only roles that manage processes. */
  everyone: boolean;
  /** The block of the page: a model of this plugin, or a note of what comes in a later story. */
  block: { use: string } | { note: string };
}

export const MENU_SECTIONS: MenuSection[] = [
  {
    key: 'inbox',
    title: 'My task inbox',
    icon: 'InboxOutlined',
    everyone: true,
    block: { use: 'BpmTaskInboxBlockModel' },
  },
  {
    key: 'start',
    title: 'Start a process',
    icon: 'PlayCircleOutlined',
    everyone: true,
    block: { note: 'The processes you may start come here, each with a start button.' },
  },
  {
    key: 'requests',
    title: 'My requests',
    icon: 'FileSearchOutlined',
    everyone: true,
    block: { note: 'The requests you started come here, with where each one is now.' },
  },
  {
    key: 'manage',
    title: 'Process management',
    icon: 'ApartmentOutlined',
    everyone: false,
    block: { use: 'BpmProcessesBlockModel' },
  },
  {
    key: 'monitor',
    title: 'Monitoring and alerts',
    icon: 'DashboardOutlined',
    everyone: false,
    block: { use: 'BpmMonitorBlockModel' },
  },
  {
    key: 'design',
    title: 'Process design',
    icon: 'EditOutlined',
    everyone: false,
    block: {
      note: 'The process designer comes here. Until then, build a process as a NocoBase workflow, or deploy a BPMN model in the settings of the BPMN engine, and add it to the process list.',
    },
  },
];

/** The uids of a section's route, tab, menu item and models, fixed so later stories can find them. */
export const sectionUids = (key: string) => ({
  page: `bpm${key}page`,
  tab: `bpm${key}tab`,
  menu: `bpm${key}menu`,
  root: `bpm${key}root`,
  grid: `bpm${key}grid`,
  block: `bpm${key}block`,
});

export const managesProcesses = (snippets: unknown) => {
  const list = Array.isArray(snippets) ? (snippets as string[]) : [];
  return !list.includes('!pm.bpm') && MANAGER_SNIPPETS.some((snippet) => list.includes(snippet));
};

export class BpmMenu {
  constructor(private bpm: PluginBpmServer) {}

  private get db() {
    return this.bpm.db;
  }

  /** Makes the menu unless its group is there already, with its pages and the roles that see each of them. */
  async ensure() {
    const db = this.db;
    if (!db.getCollection('desktopRoutes') || !db.getCollection('flowModels')) return false;
    if (await db.getRepository('desktopRoutes').findOne({ filter: { schemaUid: MENU_GROUP_UID } })) return false;
    const t = async (text: string) => {
      try {
        return await this.bpm.translate(text);
      } catch {
        return text;
      }
    };
    const titles = new Map<string, string>();
    for (const text of [
      'Processes',
      ...MENU_SECTIONS.flatMap((s) => [s.title, 'note' in s.block ? s.block.note : '']),
    ]) {
      if (text) titles.set(text, await t(text));
    }
    const transaction = await db.sequelize.transaction();
    try {
      await this.create(titles, transaction);
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
    return true;
  }

  private async create(titles: Map<string, string>, transaction: Transaction) {
    const db = this.db;
    const layouts = !!db.getCollection('desktopRoutes').getField('uiLayouts');
    const layout = layouts ? { uiLayouts: [DEFAULT_LAYOUT] } : {};
    await db.getRepository('desktopRoutes').create({
      values: {
        type: 'group',
        title: titles.get('Processes'),
        icon: 'ApartmentOutlined',
        schemaUid: MENU_GROUP_UID,
        ...layout,
        children: MENU_SECTIONS.map((section) => {
          const uids = sectionUids(section.key);
          return {
            type: 'flowPage',
            title: titles.get(section.title),
            icon: section.icon,
            schemaUid: uids.page,
            menuSchemaUid: uids.menu,
            enableTabs: false,
            displayTitle: true,
            options: { flowSurfaceMenuBindable: true },
            ...layout,
            children: [
              { type: 'tabs', schemaUid: uids.tab, tabSchemaName: `${uids.tab}name`, hidden: true, ...layout },
            ],
          };
        }),
      },
      transaction,
    });
    const routes = await db.getRepository('desktopRoutes').find({
      filter: {
        schemaUid: {
          $in: [MENU_GROUP_UID, ...MENU_SECTIONS.flatMap((s) => [sectionUids(s.key).page, sectionUids(s.key).tab])],
        },
      },
      transaction,
    });
    const idOf = new Map(routes.map((route: Row) => [route.get('schemaUid') as string, route.get('id')]));

    const models = db.getRepository('flowModels') as any;
    for (const section of MENU_SECTIONS) {
      const uids = sectionUids(section.key);
      const title = titles.get(section.title);
      await models.upsertModel(
        {
          uid: uids.root,
          parentId: uids.page,
          subKey: 'page',
          subType: 'object',
          use: 'RootPageModel',
          props: { routeId: idOf.get(uids.page), title, displayTitle: true, enableTabs: false },
          stepParams: { pageSettings: { general: { title, displayTitle: true, enableTabs: false } } },
        },
        { transaction },
      );
      const block =
        'use' in section.block
          ? { uid: uids.block, use: section.block.use }
          : {
              uid: uids.block,
              use: 'MarkdownBlockModel',
              props: { content: titles.get(section.block.note), value: titles.get(section.block.note) },
              stepParams: { markdownBlockSettings: { editMarkdown: { content: titles.get(section.block.note) } } },
            };
      const rows = { row1: [[uids.block]] };
      const sizes = { row1: [24] };
      await models.upsertModel(
        {
          uid: uids.grid,
          parentId: uids.tab,
          subKey: 'grid',
          subType: 'object',
          use: 'BlockGridModel',
          props: { rowOrder: ['row1'], rows, sizes },
          stepParams: { gridSettings: { grid: { rowOrder: ['row1'], rows, sizes } } },
          subModels: { items: [{ ...block, subKey: 'items', subType: 'array', sortIndex: 1 }] },
        },
        { transaction },
      );
    }
    await this.grant(idOf, transaction);
  }

  /**
   * Every role sees the group and the pages for everyone; only roles that manage processes see the others. Roles that
   * get new menus by default (allowNewMenu) have them all by now, so the others are taken away from those that do not.
   */
  private async grant(idOf: Map<string, unknown>, transaction: Transaction) {
    const db = this.db;
    const idsOf = (sections: MenuSection[]) =>
      sections.flatMap((s) => [idOf.get(sectionUids(s.key).page), idOf.get(sectionUids(s.key).tab)]).filter(Boolean);
    const everyone = [idOf.get(MENU_GROUP_UID), ...idsOf(MENU_SECTIONS.filter((s) => s.everyone))];
    const managers = idsOf(MENU_SECTIONS.filter((s) => !s.everyone));
    const roles = await db.getRepository('roles').find({ filter: { name: { $ne: 'root' } }, transaction });
    for (const role of roles) {
      const repository = db.getRepository<any>('roles.desktopRoutes', role.get('name'));
      if (managesProcesses(role.get('snippets'))) {
        await repository.add({ tk: [...everyone, ...managers], transaction });
      } else {
        await repository.add({ tk: everyone, transaction });
        await repository.remove({ tk: managers, transaction });
      }
    }
  }
}
