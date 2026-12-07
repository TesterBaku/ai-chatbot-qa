/**
 * What counts as the customer saying yes to a proposed booking.
 * Deliberately strict: a yes has to open the message, and anything that sounds
 * like a change or a doubt ("yes, but Thursday", "yes? not sure") is not a yes.
 */
const YES = /^(?:yes|yep|yeah|yup|sure|ok|okay|confirm(?:ed)?|correct|please (?:do|book(?: it)?)|book it|go ahead|sounds good|that'?s (?:right|correct)|perfect)\b/i;
const DOUBT = /\b(?:no|not|don'?t|do not|wait|cancel|change|but|instead|actually|hold on|stop)\b|\?/i;

export function isExplicitYes(message: string): boolean {
  const text = message.trim();
  return text.length <= 80 && YES.test(text) && !DOUBT.test(text);
}

const NO = /^(?:no|nope|nah|cancel|don'?t|do not|stop|never ?mind|not now)\b/i;

export function isExplicitNo(message: string): boolean {
  return NO.test(message.trim());
}
