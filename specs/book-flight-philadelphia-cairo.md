# Book a Flight from Philadelphia to Cairo with American Express and Remember Me

**Test ID:** TC-book-flight-philadelphia-cairo
**Priority:** High
**Type:** Positive

## What We Are Testing
End-to-end flight booking on BlazeDemo for a different route, airline and payment method:
search a route, choose a flight by flight number, pay with American Express with
"Remember me" checked, and complete the purchase.

## Preconditions
- BlazeDemo (`BASE_URL`) is reachable
- No user session is required (the site has no login for booking)

Pages in the journey: Home (`/`) → Reserve (`/reserve.php`) → Purchase (`/purchase.php`) →
Confirmation (`/confirmation.php`).

## Test Data
| Field | Value |
|-------|-------|
| Departure city | Philadelphia |
| Destination city | Cairo |
| Flight number | 9696 |
| Airline | Aer Lingus |
| Price | $200.98 |
| Passenger name, address, city, state, zip | data/book-flight-philadelphia-cairo.json |
| Card type | amex |
| Card number, month, year, name on card | data/book-flight-philadelphia-cairo.json (public test card) |
| Remember me | true |
| Expected confirmation heading | Thank you for your purchase today! |
| Expected status | PendingCapture |

## Steps
| # | Action | Expected Result |
|---|--------|------------------|
| 1 | Open the BlazeDemo home page | Heading "Welcome to the Simple Travel Agency!" is visible |
| 2 | Select "Philadelphia" as the departure city | Departure dropdown shows "Philadelphia" |
| 3 | Select "Cairo" as the destination city | Destination dropdown shows "Cairo" |
| 4 | Click "Find Flights" | Reserve page opens with heading "Flights from Philadelphia to Cairo:" |
| 5 | Locate flight number 9696 in the results | Exactly one row has flight number 9696, showing airline "Aer Lingus" and price "$200.98" |
| 6 | Click "Choose This Flight" on flight 9696 | Purchase page opens (title "BlazeDemo Purchase") |
| 7 | Enter name, address, city, state and zip code | Each field holds the entered value |
| 8 | Select card type "American Express" | Card type dropdown shows "amex" |
| 9 | Enter card number, month, year and name on card | Each field holds the entered value |
| 10 | Check "Remember me" | "Remember me" checkbox is checked |
| 11 | Click "Purchase Flight" | Confirmation page opens (title "BlazeDemo Confirmation") |
| 12 | Read the confirmation details | Heading "Thank you for your purchase today!" is visible, Status is "PendingCapture", and a non-empty booking Id is shown |

## Overall Expected Result
The user completes the booking of flight 9696 from Philadelphia to Cairo using American Express
and sees the purchase confirmation page with status "PendingCapture" and a booking Id.

## Postconditions
- A demo booking confirmation exists on the BlazeDemo test site; no cleanup required
