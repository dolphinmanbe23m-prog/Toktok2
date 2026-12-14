const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const RIDER_UID = "rider_qalyub_1";
const CAPTAIN_UID = "captain_qalyub_2";
const OTHER_UID = "other_user_3";
const ADMIN_UID = "admin_user_4";
const ADMIN_EMAIL = "dolpginmabe@gmail.com";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated users are denied on all collections", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("rides").get());
  await assertFails(unauthDb.collection("captains").get());
  await assertFails(unauthDb.collection("captain_payments").get());
  await assertFails(
    unauthDb.collection("users").doc(RIDER_UID).set({
      userId: RIDER_UID,
      displayName: "Anon",
      walletBalance: 0,
      preferredMode: "rider",
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});

test("User profile creation, PII isolation, and wallet bounds", async () => {
  const riderDb = testEnv.authenticatedContext(RIDER_UID).firestore();
  const otherDb = testEnv.authenticatedContext(OTHER_UID).firestore();
  const now = new Date(Date.now() - 2000);

  // Valid create matching AuthProfileRepository.ensureUserProfile
  await assertSucceeds(
    riderDb.collection("users").doc(RIDER_UID).set({
      userId: RIDER_UID,
      displayName: "أحمد محمد",
      email: "ahmed@example.com",
      walletBalance: 0.0,
      preferredMode: "rider",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Cannot create profile with inflated wallet balance
  await assertFails(
    otherDb.collection("users").doc(OTHER_UID).set({
      userId: OTHER_UID,
      displayName: "مهاجم",
      walletBalance: 9999.0,
      preferredMode: "rider",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Other user cannot read Rider's PII profile
  await assertFails(otherDb.collection("users").doc(RIDER_UID).get());

  // Unfiltered list on users fails for non-admin
  await assertFails(riderDb.collection("users").get());
});

test("Ride creation, captain negotiation offer, rider acceptance, tracking, and mutual rating", async () => {
  const riderDb = testEnv.authenticatedContext(RIDER_UID).firestore();
  const captainDb = testEnv.authenticatedContext(CAPTAIN_UID).firestore();
  const otherDb = testEnv.authenticatedContext(OTHER_UID).firestore();
  const now = new Date(Date.now() - 5000);

  // 1. Register Captain matching AuthProfileRepository.registerCaptain
  await assertSucceeds(
    captainDb.collection("captains").doc(CAPTAIN_UID).set({
      captainId: CAPTAIN_UID,
      fullName: "كابتن محمود",
      vehicleType: "sedan",
      vehicleModel: "هيونداي أكسنت",
      plateNumber: "ق ل ب 4821",
      serviceArea: "قليوب المحطة",
      online: true,
      verificationStatus: "approved",
      walletBalance: 50.0,
      currentLat: 30.1792,
      currentLng: 31.2056,
      completedRides: 0,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Captain cannot self-inflate walletBalance or change verificationStatus
  await assertFails(
    captainDb.collection("captains").doc(CAPTAIN_UID).update({
      walletBalance: 500.0,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Rider filtered query for online approved captains succeeds
  await assertSucceeds(
    riderDb
      .collection("captains")
      .where("online", "==", true)
      .where("verificationStatus", "==", "approved")
      .get()
  );

  // 2. Rider creates ride matching RideNegotiationRepository.createRideRequest
  await assertSucceeds(
    riderDb.collection("rides").doc("ride_1").set({
      riderId: RIDER_UID,
      riderName: "أحمد",
      vehicleType: "sedan",
      pickupName: "محطة قطار قليوب",
      pickupLat: 30.1788,
      pickupLng: 31.2059,
      dropoffName: "بلقس",
      dropoffLat: 30.1975,
      dropoffLng: 31.2410,
      distanceKm: 4.1,
      estimatedMinutes: 14,
      proposedFare: 45.0,
      paymentMethod: "instapay",
      paymentStatus: "unpaid",
      status: "searching",
      riderRated: false,
      captainRated: false,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Captain filtered radar query succeeds
  await assertSucceeds(
    captainDb.collection("rides").where("status", "==", "searching").get()
  );
  // Unfiltered rides list fails for non-admin
  await assertFails(otherDb.collection("rides").get());

  // 3. Captain submits negotiation counter-offer
  await assertSucceeds(
    captainDb.collection("rides").doc("ride_1").collection("offers").doc("offer_1").set({
      rideId: "ride_1",
      riderId: RIDER_UID,
      captainId: CAPTAIN_UID,
      captainName: "كابتن محمود",
      captainRating: 4.9,
      vehicleModel: "هيونداي أكسنت",
      plateNumber: "ق ل ب 4821",
      offeredFare: 55.0,
      etaMinutes: 4,
      captainLat: 30.1792,
      captainLng: 31.2056,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Third party cannot read offers
  await assertFails(
    otherDb.collection("rides").doc("ride_1").collection("offers").where("riderId", "==", RIDER_UID).get()
  );

  // 4. Rider accepts offer
  await assertSucceeds(
    riderDb.collection("rides").doc("ride_1").collection("offers").doc("offer_1").update({
      status: "accepted",
      updatedAt: new Date(Date.now() - 1000),
    })
  );
  await assertSucceeds(
    riderDb.collection("rides").doc("ride_1").update({
      captainId: CAPTAIN_UID,
      captainName: "كابتن محمود",
      vehicleLabel: "هيونداي أكسنت • ق ل ب 4821",
      agreedFare: 55.0,
      captainLat: 30.1792,
      captainLng: 31.2056,
      status: "accepted",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // 5. Captain updates live GPS and completes ride
  await assertSucceeds(
    captainDb.collection("rides").doc("ride_1").update({
      captainLat: 30.184,
      captainLng: 31.215,
      status: "completed",
      paymentStatus: "paid",
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Terminal state lock: cannot reopen completed ride
  await assertFails(
    captainDb.collection("rides").doc("ride_1").update({
      status: "searching",
      updatedAt: new Date(Date.now() - 200),
    })
  );

  // 6. Mutual Ratings succeed after completion
  await assertSucceeds(
    riderDb.collection("ratings").doc("ride_1_rider_to_captain").set({
      rideId: "ride_1",
      fromUserId: RIDER_UID,
      fromName: "أحمد",
      targetUserId: CAPTAIN_UID,
      direction: "rider_to_captain",
      stars: 5,
      tags: ["القيادة هادئة"],
      createdAt: new Date(Date.now() - 200),
    })
  );
  await assertSucceeds(
    captainDb.collection("ratings").doc("ride_1_captain_to_rider").set({
      rideId: "ride_1",
      fromUserId: CAPTAIN_UID,
      fromName: "كابتن محمود",
      targetUserId: RIDER_UID,
      direction: "captain_to_rider",
      stars: 5,
      tags: ["راكب محترم"],
      createdAt: new Date(Date.now() - 200),
    })
  );
});

test("Captain payments: captain cannot self-approve, spoofed admin rejected, verified admin approves", async () => {
  const captainDb = testEnv.authenticatedContext(CAPTAIN_UID).firestore();
  const spoofedAdminDb = testEnv
    .authenticatedContext(OTHER_UID, { email: ADMIN_EMAIL, email_verified: false })
    .firestore();
  const realAdminDb = testEnv
    .authenticatedContext(ADMIN_UID, { email: ADMIN_EMAIL, email_verified: true })
    .firestore();
  const now = new Date(Date.now() - 4000);

  // Create captain doc first
  await assertSucceeds(
    captainDb.collection("captains").doc(CAPTAIN_UID).set({
      captainId: CAPTAIN_UID,
      fullName: "كابتن محمود",
      vehicleType: "sedan",
      vehicleModel: "أكسنت",
      plateNumber: "ق ل ب 1122",
      serviceArea: "قليوب",
      online: true,
      verificationStatus: "approved",
      walletBalance: 50.0,
      currentLat: 30.1792,
      currentLng: 31.2056,
      completedRides: 0,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Captain submits pending payment request
  await assertSucceeds(
    captainDb.collection("captain_payments").doc("pay_1").set({
      captainId: CAPTAIN_UID,
      captainName: "كابتن محمود",
      amount: 150.0,
      method: "vodafone_cash",
      referenceNumber: "VF-552190",
      senderWallet: "01001234567",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Captain CANNOT approve their own payment
  await assertFails(
    captainDb.collection("captain_payments").doc("pay_1").update({
      status: "approved",
      reviewedBy: CAPTAIN_UID,
      reviewedAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Unverified email spoof CANNOT approve
  await assertFails(
    spoofedAdminDb.collection("captain_payments").doc("pay_1").update({
      status: "approved",
      reviewedBy: OTHER_UID,
      reviewedAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Verified Admin CAN approve payment & credit captain wallet
  await assertSucceeds(
    realAdminDb.collection("captain_payments").doc("pay_1").update({
      status: "approved",
      adminNote: "تم التحقق من التحويل",
      reviewedBy: ADMIN_UID,
      reviewedAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );
  await assertSucceeds(
    realAdminDb.collection("captains").doc(CAPTAIN_UID).update({
      walletBalance: 200.0,
      verificationStatus: "approved",
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("App settings: signed-in read, non-admin denied, admin sets fixed commission and recharge accounts", async () => {
  const riderDb = testEnv.authenticatedContext(RIDER_UID).firestore();
  const realAdminDb = testEnv
    .authenticatedContext(ADMIN_UID, { email: ADMIN_EMAIL, email_verified: true })
    .firestore();
  const now = new Date(Date.now() - 2000);

  // Non-admin cannot modify pricing/commission settings
  await assertFails(
    riderDb.collection("app_settings").doc("pricing").set({
      fixedCommissionEgp: 0,
      minCaptainBalanceEgp: 0,
      vodafoneCashNumber: "01000000000",
      instapayAddress: "hacker@instapay",
      updatedBy: RIDER_UID,
      updatedAt: now,
    })
  );

  // Admin sets fixed commission = 7 EGP & min captain balance = 10 EGP
  await assertSucceeds(
    realAdminDb.collection("app_settings").doc("pricing").set({
      fixedCommissionEgp: 7.0,
      minCaptainBalanceEgp: 10.0,
      vodafoneCashNumber: "01007429910",
      instapayAddress: "qalyubgo@instapay",
      updatedBy: ADMIN_UID,
      updatedAt: now,
    })
  );

  // Signed-in users can read pricing settings
  await assertSucceeds(riderDb.collection("app_settings").doc("pricing").get());
});

test("Captain balance < 10 EGP blocks offer submission; recharge supports Vodafone/InstaPay with screenshot", async () => {
  const riderDb = testEnv.authenticatedContext(RIDER_UID).firestore();
  const captainDb = testEnv.authenticatedContext(CAPTAIN_UID).firestore();
  const now = new Date(Date.now() - 3000);

  // Create captain with 50 EGP initially, then drop balance below 10 EGP (9.5 EGP)
  await assertSucceeds(
    captainDb.collection("captains").doc(CAPTAIN_UID).set({
      captainId: CAPTAIN_UID,
      fullName: "كابتن سالم",
      contactPhone: "01012345678",
      vehicleType: "sedan",
      vehicleModel: "لانسر",
      plateNumber: "ق ل ب 7788",
      serviceArea: "قليوب",
      online: true,
      verificationStatus: "approved",
      walletBalance: 50.0,
      currentLat: 30.1792,
      currentLng: 31.2056,
      completedRides: 0,
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertSucceeds(
    captainDb.collection("captains").doc(CAPTAIN_UID).update({
      walletBalance: 9.5,
      online: false,
      updatedAt: new Date(Date.now() - 2000),
    })
  );

  await assertSucceeds(
    riderDb.collection("rides").doc("ride_lowbal").set({
      riderId: RIDER_UID,
      riderName: "سارة",
      vehicleType: "sedan",
      pickupName: "ميت حلفا",
      pickupLat: 30.165,
      pickupLng: 31.21,
      dropoffName: "محطة قليوب",
      dropoffLat: 30.1788,
      dropoffLng: 31.2059,
      distanceKm: 2.0,
      estimatedMinutes: 8,
      proposedFare: 30.0,
      paymentMethod: "cash",
      paymentStatus: "unpaid",
      status: "searching",
      riderRated: false,
      captainRated: false,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Offer submission MUST fail while walletBalance < 10
  await assertFails(
    captainDb.collection("rides").doc("ride_lowbal").collection("offers").doc("offer_low").set({
      rideId: "ride_lowbal",
      riderId: RIDER_UID,
      captainId: CAPTAIN_UID,
      captainName: "كابتن سالم",
      captainPhone: "01012345678",
      captainRating: 5.0,
      vehicleModel: "لانسر",
      plateNumber: "ق ل ب 7788",
      offeredFare: 30.0,
      etaMinutes: 3,
      captainLat: 30.1792,
      captainLng: 31.2056,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Captain recharge via InstaPay with receipt screenshot succeeds; unsupported method denied
  await assertSucceeds(
    captainDb.collection("captain_payments").doc("pay_instapay").set({
      captainId: CAPTAIN_UID,
      captainName: "كابتن سالم",
      amount: 100.0,
      method: "instapay",
      referenceNumber: "IPN-992211",
      senderWallet: "salem@instapay",
      receiptImageBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertFails(
    captainDb.collection("captain_payments").doc("pay_invalid").set({
      captainId: CAPTAIN_UID,
      captainName: "كابتن سالم",
      amount: 100.0,
      method: "cash",
      referenceNumber: "CASH-111",
      senderWallet: "01012345678",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    })
  );
});

test("Post-accept phone sharing and in-ride chat messages security", async () => {
  const riderDb = testEnv.authenticatedContext(RIDER_UID).firestore();
  const captainDb = testEnv.authenticatedContext(CAPTAIN_UID).firestore();
  const otherDb = testEnv.authenticatedContext(OTHER_UID).firestore();
  const now = new Date(Date.now() - 4000);

  await assertSucceeds(
    captainDb.collection("captains").doc(CAPTAIN_UID).set({
      captainId: CAPTAIN_UID,
      fullName: "كابتن طارق",
      contactPhone: "01099887766",
      vehicleType: "sedan",
      vehicleModel: "نيسان صني",
      plateNumber: "ق ل ب 3344",
      serviceArea: "قليوب",
      online: true,
      verificationStatus: "approved",
      walletBalance: 50.0,
      currentLat: 30.1792,
      currentLng: 31.2056,
      completedRides: 0,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Cannot pre-populate riderPhone/captainPhone on create (searching)
  await assertFails(
    riderDb.collection("rides").doc("ride_chat_bad").set({
      riderId: RIDER_UID,
      riderName: "أحمد",
      riderPhone: "01011111111",
      vehicleType: "sedan",
      pickupName: "ميدان العاشر قليوب",
      pickupLat: 30.181,
      pickupLng: 31.208,
      dropoffName: "سنديون",
      dropoffLat: 30.221,
      dropoffLng: 31.219,
      distanceKm: 4.5,
      estimatedMinutes: 14,
      proposedFare: 50.0,
      paymentMethod: "cash",
      paymentStatus: "unpaid",
      status: "searching",
      riderRated: false,
      captainRated: false,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Valid create in searching state
  await assertSucceeds(
    riderDb.collection("rides").doc("ride_chat").set({
      riderId: RIDER_UID,
      riderName: "أحمد",
      vehicleType: "sedan",
      pickupName: "ميدان العاشر قليوب",
      pickupLat: 30.181,
      pickupLng: 31.208,
      dropoffName: "سنديون",
      dropoffLat: 30.221,
      dropoffLng: 31.219,
      distanceKm: 4.5,
      estimatedMinutes: 14,
      proposedFare: 50.0,
      paymentMethod: "cash",
      paymentStatus: "unpaid",
      status: "searching",
      riderRated: false,
      captainRated: false,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Chat message blocked while ride is still searching (not accepted yet)
  await assertFails(
    riderDb.collection("rides").doc("ride_chat").collection("messages").doc("m0").set({
      rideId: "ride_chat",
      riderId: RIDER_UID,
      captainId: CAPTAIN_UID,
      senderId: RIDER_UID,
      senderName: "أحمد",
      senderRole: "rider",
      text: "ألو",
      createdAt: now,
    })
  );

  // Rider accepts captain offer and reveals phones
  await assertSucceeds(
    riderDb.collection("rides").doc("ride_chat").update({
      captainId: CAPTAIN_UID,
      captainName: "كابتن طارق",
      captainPhone: "01099887766",
      riderPhone: "01055443322",
      vehicleLabel: "نيسان صني • ق ل ب 3344",
      agreedFare: 50.0,
      captainLat: 30.1792,
      captainLng: 31.2056,
      status: "accepted",
      updatedAt: new Date(Date.now() - 1500),
    })
  );

  // Both Rider & assigned Captain can send/read chat messages once accepted
  await assertSucceeds(
    riderDb.collection("rides").doc("ride_chat").collection("messages").doc("m1").set({
      rideId: "ride_chat",
      riderId: RIDER_UID,
      captainId: CAPTAIN_UID,
      senderId: RIDER_UID,
      senderName: "أحمد",
      senderRole: "rider",
      text: "أنا واقف أمام صيدلية الأمل",
      createdAt: new Date(Date.now() - 1000),
    })
  );
  await assertSucceeds(
    captainDb.collection("rides").doc("ride_chat").collection("messages").doc("m2").set({
      rideId: "ride_chat",
      riderId: RIDER_UID,
      captainId: CAPTAIN_UID,
      senderId: CAPTAIN_UID,
      senderName: "كابتن طارق",
      senderRole: "captain",
      text: "وصلت قريب منك خلال دقيقتين",
      createdAt: new Date(Date.now() - 500),
    })
  );

  // Outsider cannot read or send messages on this ride
  await assertFails(
    otherDb.collection("rides").doc("ride_chat").collection("messages").doc("m3").set({
      rideId: "ride_chat",
      riderId: RIDER_UID,
      captainId: CAPTAIN_UID,
      senderId: OTHER_UID,
      senderName: "متطفل",
      senderRole: "rider",
      text: "مرحبا",
      createdAt: new Date(Date.now() - 400),
    })
  );
  await assertFails(
    otherDb.collection("rides").doc("ride_chat").collection("messages").where("riderId", "==", RIDER_UID).get()
  );
});
