export const EXPENSE_CATEGORIES = Object.freeze(['Food', 'Travel', 'Shopping', 'Bills', 'Entertainment', 'Health', 'Other']);
export const EXPENSE_DESCRIPTION_LIMIT = 200;

const MAX_AMOUNT_DIGITS = 10;
const MAX_AMOUNT_INPUT_LENGTH = 32;
const PAISE_PER_RUPEE = 100n;
const ENTRY_AMOUNT = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
const DECIMAL_AMOUNT = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/;

const rupees = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 2,
});

export function toPaise(value) {
  const match = DECIMAL_AMOUNT.exec(String(value));
  if (!match) {
    return null;
  }
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  const digits = whole + fraction;
  const boundary = whole.length + Number(exponent) + 2;
  if (!Number.isSafeInteger(boundary) || boundary > 64) {
    return null;
  }
  if (boundary < 0) {
    return 0n;
  }
  // Legacy responses can contain sub-paisa values. Round once before adding row amounts.
  const paise = BigInt(digits.slice(0, boundary).padEnd(boundary, '0') || '0');
  const rounded = (digits[boundary] ?? '0') >= '5' ? paise + 1n : paise;
  return sign === '-' ? -rounded : rounded;
}

export function validateExpense(description, amount) {
  const trimmedDescription = description.trim();
  const enteredAmount = amount.trim();
  const errors = {};
  if (!trimmedDescription) {
    errors.description = 'Enter an expense description.';
  } else if (trimmedDescription.length > EXPENSE_DESCRIPTION_LIMIT) {
    errors.description = 'Keep the description within 200 characters.';
  }

  if (!enteredAmount) {
    errors.amount = 'Enter an amount.';
  } else if (enteredAmount.startsWith('-')) {
    errors.amount = 'Enter an amount of at least ₹0.01.';
  } else if (enteredAmount.length > MAX_AMOUNT_INPUT_LENGTH || !ENTRY_AMOUNT.test(enteredAmount)) {
    errors.amount = 'Enter a decimal amount using digits and a dot.';
  } else {
    const [whole, fraction = ''] = enteredAmount.split('.');
    const integer = whole.replace(/^0+/, '') || '0';
    if (integer.length > MAX_AMOUNT_DIGITS) {
      errors.amount = 'Use at most 10 digits before the decimal point.';
    } else if (fraction.length > 2) {
      errors.amount = 'Use at most two decimal places.';
    } else {
      const paise = toPaise(`${integer}${fraction ? `.${fraction}` : ''}`);
      if (paise < 1n) {
        errors.amount = 'Enter an amount of at least ₹0.01.';
      } else if (!errors.description) {
        return { expense: { description: trimmedDescription, amount: Number(paise) / Number(PAISE_PER_RUPEE) }, errors };
      }
    }
  }
  return { expense: null, errors };
}

export function formatMoney(paise) {
  const absolute = paise < 0n ? -paise : paise;
  const fraction = String(absolute % PAISE_PER_RUPEE).padStart(2, '0');
  const sign = paise < 0n ? '-' : '';
  return rupees.format(`${sign}${absolute / PAISE_PER_RUPEE}.${fraction}`);
}

export function averagePaise(total, count) {
  if (!count) {
    return 0n;
  }
  const divisor = BigInt(count);
  if (total < 0n) {
    return -((-total + divisor / 2n) / divisor);
  }
  return (total + divisor / 2n) / divisor;
}
