/**
 * THIS IS THE ONE FILE TO EDIT for the page about the developer (/developer).
 *
 * Every todo("...") below is something only you can tell. Put your text, in quotes, in place of the whole todo("..."):
 *
 *     role: todo("Your role, such as Backend developer"),     becomes     role: "Your real role",
 *
 * Something you would rather not have on the page: delete its line.
 * What is still a todo shows with a dashed outline while you work on the site (npm run dev). A published page leaves it out,
 * and `npm run build` names what is still missing.
 */
import { todo, type Developer } from "../lib/todo";

export const DEVELOPER: Developer = {
  name: "Doki Venkateswararao",
  place: "Bengaluru, India",
  github: "https://github.com/Venkey-doki",
  linkedin: "https://in.linkedin.com/in/doki-venkateswararao",

  // Still missing.
  role: todo("Your role, such as Backend developer"),
  photo: todo('Your photo: put portrait.jpg into website/public, and write "/portrait.jpg" here'),
  bio: [todo("First line about you: what you work on"), todo("Second line: anything a reader should know about you"), todo("Third line, if you want one")],
  why: todo("Why you built Auxin, in your own words. Two or three sentences."),
  email: todo("Your email address"),
  x: todo("Your X profile, such as https://x.com/yourname"),
  website: todo("Your own website, such as https://yourname.dev"),
  more: [
    todo('Another place to find you, written as { label: "Mastodon", url: "https://..." }'),
    todo('One more, written as { label: "YouTube", url: "https://..." }'),
  ],
};
