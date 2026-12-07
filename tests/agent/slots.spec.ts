import { test, expect } from '@playwright/test';
import { fromSpans, spansInMessage, type Spans } from '../../lib/booking/providers/slots.js';

/**
 * The slot-filling agent's code, with no model: what happens to the words a model copies
 * out of a message. The model's part (copying the right words) is measured by the
 * trajectory tests on the nightly run.
 */
const TODAY = '2027-03-01'; // a Monday
const blank: Spans = { appliance: '', brand: '', town: '', day: '', time: '', name: '', phone: '', start_over: false };

test.describe('slot-filling agent: copied words to booking details', { tag: '@agent-slots' }, () => {
  test('copied words become the values the tools take', () => {
    const message = 'Please book a Bosch dishwasher repair in Pine Ridge on March 9 from 12 to 2. My name is Lee Park, phone (555) 555-0102.';
    const spans = { ...blank, appliance: 'dishwasher', brand: 'Bosch', town: 'Pine Ridge', day: 'March 9', time: '12 to 2', name: 'Lee Park', phone: '(555) 555-0102' };
    expect(fromSpans(spans, message, TODAY)).toMatchObject({
      appliance: 'dishwasher', brand: 'Bosch', town: 'Pine Ridge', date: '2027-03-09', window: '12-14', name: 'Lee Park', phone: '555-555-0102',
    });
  });

  test('everyday words map to what the shop books', () => {
    const out = fromSpans({ ...blank, appliance: 'fridge', day: 'tomorrow', time: 'morning' }, 'My fridge died, can you come tomorrow morning?', TODAY);
    expect(out).toMatchObject({ appliance: 'refrigerator', date: '2027-03-02', partOfDay: 'morning' });
    expect(out.window).toBeUndefined();
  });

  test('a detail the customer never wrote is dropped, however plausible', () => {
    const message = 'Can someone fix my washer tomorrow?';
    const invented = { ...blank, appliance: 'washer', day: 'tomorrow', town: 'Riverton', name: 'Dana Lee', phone: '555-555-0101', time: '10am' };
    expect(spansInMessage(invented, message)).toEqual({ ...blank, appliance: 'washer', day: 'tomorrow' });
    const out = fromSpans(invented, message, TODAY);
    expect(out).toMatchObject({ appliance: 'washer', date: '2027-03-02' });
    expect([out.town, out.name, out.phone, out.window]).toEqual([undefined, undefined, undefined, undefined]);
  });

  test('things the shop cannot book are reported, not booked', () => {
    expect(fromSpans({ ...blank, appliance: 'air conditioner' }, 'Can you fix my air conditioner?', TODAY)).toMatchObject({ unsupportedAppliance: 'air conditioner' });
    expect(fromSpans({ ...blank, brand: 'Sub-Zero', appliance: 'fridge' }, 'Sub-Zero fridge repair please', TODAY)).toMatchObject({ unsupportedBrand: 'Sub-Zero' });
    const town = fromSpans({ ...blank, town: 'Springfield' }, 'Dishwasher repair in Springfield', TODAY);
    expect(town).toMatchObject({ unknownTown: 'Springfield' });
    expect(town.town).toBeUndefined();
  });

  test('markup as a name and a 7-digit phone number are not accepted', () => {
    const message = 'My name is <script>alert(1)</script>, phone 555-0199.';
    const out = fromSpans({ ...blank, name: '<script>alert(1)</script>', phone: '555-0199' }, message, TODAY);
    expect([out.name, out.phone]).toEqual([undefined, undefined]);
  });

  test('"start over" needs the customer to have said it', () => {
    expect(fromSpans({ ...blank, start_over: true }, 'Yes', TODAY).startOver).toBe(false);
    expect(fromSpans({ ...blank, start_over: true }, 'Start over please', TODAY).startOver).toBe(true);
  });
});
