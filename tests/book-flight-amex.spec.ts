import { test, expect } from '@playwright/test';
import { HomePage } from '../src/pages/HomePage';
import { ReservePage } from '../src/pages/ReservePage';
import { PurchasePage } from '../src/pages/PurchasePage';
import { ConfirmationPage } from '../src/pages/ConfirmationPage';
import data from '../data/book-flight-amex.json';

test.describe('TC-book-flight-amex: Book a flight with American Express (E2E)', () => {
  test('guest books Boston → Rome flight paying with American Express', async ({ page }) => {
    const home = new HomePage(page);
    const reserve = new ReservePage(page);
    const purchase = new PurchasePage(page);
    const confirmation = new ConfirmationPage(page);

    await test.step('1. Open the home page', async () => {
      await home.open();
      await expect(home.heading).toHaveText(data.homeHeading);
    });

    await test.step('2. Select departure city', async () => {
      await home.selectDeparture(data.route.departure);
      await expect(home.departureSelect).toHaveValue(data.route.departure);
    });

    await test.step('3. Select destination city', async () => {
      await home.selectDestination(data.route.destination);
      await expect(home.destinationSelect).toHaveValue(data.route.destination);
    });

    await test.step('4. Find flights', async () => {
      await home.findFlights();
      await expect(reserve.heading).toHaveText(data.reserveHeading);
    });

    await test.step('5. Locate the flight by number', async () => {
      await expect(reserve.flightRow(data.flightNumber)).toHaveCount(1);
    });

    await test.step('6. Choose the flight', async () => {
      await reserve.chooseFlight(data.flightNumber);
      await expect(purchase.heading).toContainText(data.purchaseHeadingPattern);
    });

    await test.step('7. Enter passenger details', async () => {
      await purchase.fillPassengerDetails(data.passenger);
      await expect(purchase.nameInput).toHaveValue(data.passenger.name);
      await expect(purchase.addressInput).toHaveValue(data.passenger.address);
      await expect(purchase.cityInput).toHaveValue(data.passenger.city);
      await expect(purchase.stateInput).toHaveValue(data.passenger.state);
      await expect(purchase.zipCodeInput).toHaveValue(data.passenger.zipCode);
    });

    await test.step('8. Select card type', async () => {
      await purchase.selectCardType(data.payment.cardType);
      await expect(purchase.cardTypeSelect).toHaveValue(data.payment.cardType);
    });

    await test.step('9. Enter card details', async () => {
      await purchase.fillCardDetails(data.payment);
      await expect(purchase.cardNumberInput).toHaveValue(data.payment.cardNumber);
      await expect(purchase.monthInput).toHaveValue(data.payment.month);
      await expect(purchase.yearInput).toHaveValue(data.payment.year);
      await expect(purchase.nameOnCardInput).toHaveValue(data.payment.nameOnCard);
    });

    await test.step('10. Set "Remember me"', async () => {
      await purchase.setRememberMe(data.rememberMe);
      await expect(purchase.rememberMeCheckbox).toBeChecked({ checked: data.rememberMe });
    });

    await test.step('11. Purchase the flight', async () => {
      await purchase.purchaseFlight();
      await expect(confirmation.heading).toHaveText(data.confirmation.heading);
    });

    await test.step('12. Verify purchase details', async () => {
      await expect(confirmation.detailValue(data.confirmation.statusLabel)).toHaveText(data.confirmation.status);
      await expect(confirmation.detailValue(data.confirmation.idLabel)).not.toBeEmpty();
    });
  });
});
