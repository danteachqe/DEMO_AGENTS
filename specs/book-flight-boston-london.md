# Book a Flight from Boston to London with Visa

**Test ID:** TC-book-flight-boston-london
**Priority:** High
**Type:** Positive

## What We Are Testing
End-to-end flight booking on BlazeDemo: search a route, choose a flight by flight number, enter
passenger and Visa card details, and complete the purchase.

## Preconditions
- BlazeDemo (`BASE_URL`) is reachable
- No user session is required (the site has no login for booking)

Pages in the journey: Home (`/`) → Reserve (`/reserve.php`) → Purchase (`/purchase.php`) →
Confirmation (`/confirmation.php`).

## Test Data
| Field | Value |
|-------|-------|
| Departure city | Boston |
| Destination city | London |
| Flight number | 43 |
| Airline | Virgin America |
| Price | $472.56 |
| Passenger name, address, city, state, zip | data/book-flight-boston-london.json |
| Card type | visa |
| Card number, month, year, name on card | data/book-flight-boston-london.json (public test card) |
| Remember me | false |
| Expected confirmation heading | Thank you for your purchase today! |
| Expected status | PendingCapture |

## Steps
| # | Action | Expected Result |
|---|--------|------------------|
| 1 | Open the BlazeDemo home page | Heading "Welcome to the Simple Travel Agency!" is visible |
| 2 | Select "Boston" as the departure city | Departure dropdown shows "Boston" |
| 3 | Select "London" as the destination city | Destination dropdown shows "London" |
| 4 | Click "Find Flights" | Reserve page opens with heading "Flights from Boston to London:" |
| 5 | Locate flight number 43 in the results | Exactly one row has flight number 43, showing airline "Virgin America" and price "$472.56" |
| 6 | Click "Choose This Flight" on flight 43 | Purchase page opens (title "BlazeDemo Purchase") |
| 7 | Enter name, address, city, state and zip code | Each field holds the entered value |
| 8 | Select card type "Visa" | Card type dropdown shows "visa" |
| 9 | Enter card number, month, year and name on card | Each field holds the entered value |
| 10 | Leave "Remember me" unchecked | "Remember me" checkbox is not checked |
| 11 | Click "Purchase Flight" | Confirmation page opens (title "BlazeDemo Confirmation") |
| 12 | Read the confirmation details | Heading "Thank you for your purchase today!" is visible, Status is "PendingCapture", and a non-empty booking Id is shown |

## Overall Expected Result
The user completes the booking of flight 43 from Boston to London and sees the purchase
confirmation page with status "PendingCapture" and a booking Id.

## Postconditions
- A demo booking confirmation exists on the BlazeDemo test site; no cleanup required
