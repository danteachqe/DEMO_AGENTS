import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export interface PassengerDetails {
  name: string;
  address: string;
  city: string;
  state: string;
  zipCode: string;
}

export interface CardDetails {
  type: string;
  number: string;
  month: string;
  year: string;
  nameOnCard: string;
}

export class PurchasePage extends BasePage {
  readonly nameInput: Locator;
  readonly addressInput: Locator;
  readonly cityInput: Locator;
  readonly stateInput: Locator;
  readonly zipCodeInput: Locator;
  readonly cardTypeSelect: Locator;
  readonly cardNumberInput: Locator;
  readonly cardMonthInput: Locator;
  readonly cardYearInput: Locator;
  readonly nameOnCardInput: Locator;
  readonly rememberMeCheckbox: Locator;
  readonly purchaseButton: Locator;

  constructor(page: Page) {
    super(page);
    this.nameInput = page.locator('#inputName');
    this.addressInput = page.locator('#address');
    this.cityInput = page.locator('#city');
    this.stateInput = page.locator('#state');
    this.zipCodeInput = page.locator('#zipCode');
    this.cardTypeSelect = page.locator('#cardType');
    this.cardNumberInput = page.locator('#creditCardNumber');
    this.cardMonthInput = page.locator('#creditCardMonth');
    this.cardYearInput = page.locator('#creditCardYear');
    this.nameOnCardInput = page.locator('#nameOnCard');
    this.rememberMeCheckbox = page.locator('#rememberMe');
    this.purchaseButton = page.getByRole('button', { name: 'Purchase Flight' });
  }

  async fillPassengerDetails(passenger: PassengerDetails): Promise<void> {
    await this.nameInput.fill(passenger.name);
    await this.addressInput.fill(passenger.address);
    await this.cityInput.fill(passenger.city);
    await this.stateInput.fill(passenger.state);
    await this.zipCodeInput.fill(passenger.zipCode);
  }

  async selectCardType(cardType: string): Promise<void> {
    await this.cardTypeSelect.selectOption(cardType);
  }

  async fillCardDetails(card: CardDetails): Promise<void> {
    await this.cardNumberInput.fill(card.number);
    await this.cardMonthInput.fill(card.month);
    await this.cardYearInput.fill(card.year);
    await this.nameOnCardInput.fill(card.nameOnCard);
  }

  async setRememberMe(checked: boolean): Promise<void> {
    await this.rememberMeCheckbox.setChecked(checked);
  }

  async purchaseFlight(): Promise<void> {
    await this.purchaseButton.click();
    await this.waitForPageLoad();
  }
}
