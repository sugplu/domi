// Domi Buddy: the Dominares apps that may show Domi in a small panel of their own (the page /buddy, in a frame).
// One list for the page (the name and the first questions it offers) and for the server (src/buddy.js: which web
// addresses may put /buddy in a frame, and what Domi is told about the app it is open in). An app is known by its
// id only: the page never sends, and the server never takes, any words about an app from outside this file.

export const BUDDY_APPS = {
  i5: {
    name: "I-5 Buddy",
    origins: ["https://i5.dominares.org"],
    road: true,
    chips: ["How's I-5 right now?", "Any chain controls on the Grapevine?", "What's worth a stop on I-5?"],
  },
  vegas: {
    name: "Vegas Buddy",
    origins: ["https://vegas.dominares.org"],
    road: true,
    chips: ["How's I-15 to Vegas right now?", "Weather in Las Vegas today?", "Where should I stop on the way?"],
  },
  viralcut: {
    name: "Viralcut",
    origins: ["https://viral.dominares.org"],
    chips: ["Write a hook for my video", "Caption ideas for a food clip", "What makes a short video work?"],
  },
  register: {
    name: "Simple Register",
    origins: ["https://simplepos.dominares.org"],
    chips: ["What is 8.75% tax on $42.50?", "Write a short sign for a sale", "Ideas to sell more on a slow day"],
  },
  invoicer: {
    name: "Invoicer",
    origins: ["https://invoices.dominares.org"],
    chips: ["Write a polite late payment note", "What is 2% off $386.40?", "How do I word a return policy?"],
  },
  maproom: {
    name: "Map Room",
    origins: ["https://maproom.dominares.org"],
    chips: ["What is a parcel map?", "How do I read a zoning map?", "What is a Sanborn map?"],
  },
  tools: {
    name: "Dominares",
    origins: ["https://dominares.org"],
    chips: ["What does Dominares make?", "What's up today?", "How's I-5 right now?"],
  },
};

/** The app with this id, or null: only an id on the list above is an app. */
export function buddyApp(id) {
  return typeof id === "string" && Object.hasOwn(BUDDY_APPS, id) ? BUDDY_APPS[id] : null;
}
