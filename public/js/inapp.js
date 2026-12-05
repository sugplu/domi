// Domi's iPhone app shows these same pages in a web view that fills the screen, and names itself in the user
// agent ("DomiApp/1.0.0"). In the app a tap shows no grey flash. The app said so in a stylesheet of its own, next
// to its paddings for the status bar and the home indicator, and it takes that stylesheet away once the pages
// look after the safe areas themselves (see "safe areas" in css/domi.css): the flash would be back in the app.
// So the pages keep it away for the app: html.in-app in css/domi.css. A browser is told nothing new.
if (/\bDomiApp\//.test(navigator.userAgent)) document.documentElement.classList.add("in-app");
