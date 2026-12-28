// A Handlebars helper for amounts in words in notification messages (STORY-115):
//
//   {{amountInWords $context.data.total}}            یک میلیون و دویست هزار ریال
//   {{amountInWords $context.data.total "toman"}}    یکصد و بیست هزار تومان
//
// Like {{jalali}} (jalali-handlebars.ts), it is registered on the Handlebars instance of @nocobase/utils, which
// plugin-notification-manager compiles message templates with. The amount is a stored rial amount.

import { Handlebars } from '@nocobase/utils';
import { amountInWords } from '../shared/amount-in-words';

export function registerAmountInWordsHelper() {
  Handlebars.registerHelper('amountInWords', function (value: unknown, ...args: any[]) {
    // Handlebars passes its options object last; the unit is the optional positional argument before it.
    args.pop();
    const unit = args[0] === 'toman' ? 'toman' : 'rial';
    return amountInWords(value, unit);
  });
}
