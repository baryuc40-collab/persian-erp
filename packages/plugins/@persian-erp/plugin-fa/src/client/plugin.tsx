import { Plugin } from '@nocobase/client';
// @ts-ignore
import pkg from '../../package.json';
import { IranianCurrency, IranianCurrencyFieldInterface, registerCurrencyModels } from './currency';
import models from './models';
import { DigitsSettings } from './DigitsSettings';
import { FaProvider } from './FaProvider';
import { registerIranianFields } from './iranian-fields';
import { PersianSettings } from './PersianSettings';
import { registerPrintAction, setPrintHeader } from './print';
import {
  CalendarSettings,
  installJalali,
  installJalaliPickers,
  JalaliDatePicker,
  registerJalaliModels,
  setCalendarLanguageSource,
  setSystemCalendar,
  withCalendarHeader,
} from './jalali';

export class PluginFaClient extends Plugin {
  async load() {
    // Adds the Jalali calendar to the shared dayjs instance; the default calendar stays Gregorian.
    installJalali();
    setCalendarLanguageSource(() => this.app.i18n.language);
    await this.loadSystemCalendar();
    // Relative date filters ("this month") are resolved on the server, which has to know the user's calendar.
    this.app.apiClient.axios.interceptors.request.use(withCalendarHeader);
    this.app.addComponents({ DatePicker: JalaliDatePicker });
    installJalaliPickers();
    this.app.addUserCenterSettingsItem({ name: 'calendar', Component: CalendarSettings, sort: 360 });
    this.app.addUserCenterSettingsItem({ name: 'digits', Component: DigitsSettings, sort: 361 });
    this.flowEngine.registerModels(models);
    registerJalaliModels(this.flowEngine);
    this.app.pluginSettingsManager.add('persian-erp', {
      icon: 'GlobalOutlined',
      title: `{{t("Persian", { ns: "${pkg.name}" })}}`,
      Component: PersianSettings,
      aclSnippet: 'pm.persian-erp',
    });
    // Amounts in rials or tomans (STORY-054).
    this.app.addComponents({ IranianCurrency });
    this.app.dataSourceManager.addFieldInterfaces([IranianCurrencyFieldInterface]);
    registerCurrencyModels(this.flowEngine);
    // National ID, Sheba and other Iranian field types (EPIC-013).
    registerIranianFields(this.app, this.flowEngine);
    // Right-to-left printing with a letterhead and signature boxes (STORY-116), once plugin-action-print is loaded.
    if (!registerPrintAction(this.flowEngine)) {
      for (const name of ['action-print', '@nocobase/plugin-action-print']) {
        this.app.eventBus.addEventListener(`plugin:${name}:loaded`, () => registerPrintAction(this.flowEngine));
      }
    }
    this.app.use(FaProvider);
  }

  // The administrator's default calendar (STORY-048) and the letterhead of printed documents (STORY-116). Without it, the calendar follows the language as before.
  async loadSystemCalendar() {
    try {
      const { data } = await this.app.apiClient.request({ url: 'persianErp:getSettings' });
      setSystemCalendar(data?.data?.calendar ?? null);
      setPrintHeader(data?.data?.print);
    } catch {
      setSystemCalendar(null);
    }
  }
}

export default PluginFaClient;
