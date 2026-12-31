# moodle-publish

Put a Quarto website inside your Moodle course, with one command.

Your students open it like any other item in the course, signed in as usual. You don't need Git,
GitHub or a web server, and nor do they.

## Getting started

You need Quarto 1.11 or later, and Google Chrome or Microsoft Edge.

1. In your website's folder (the one that holds `_quarto.yml`), run

   ```sh
   quarto add Pat-Laub/moodle-publish
   ```

2. Copy the address of your course page in Moodle, and put it in quotes here:

   ```sh
   quarto run _extensions/Pat-Laub/moodle-publish/publish.ts "https://moodle.example.edu/course/view.php?id=123"
   ```

3. A Chrome window opens. Sign in to Moodle there as you normally would, then leave the window alone
   until it closes.

The website is now a new item in your course, **hidden from students**. Look through it, move it to
where you want it, then show it to students from its menu in Moodle.

## Updating

Run it again, without the address:

```sh
quarto run _extensions/Pat-Laub/moodle-publish/publish.ts
```

It renders your website and sends only the files that changed. The item stays the same one, so links
to it keep working, and so do the name, place and settings that you gave it in Moodle.

The address is kept in a file called `_moodle.json`. If you delete that file, the next run asks for an
address again and can make a new item.

## Options

| | |
|---|---|
| `--name "Lecture notes"` | what to call a new item, instead of "Course Website" |
| `--no-render` | send the website as it was last rendered |
| `--folder public` | send this folder as it is, even if it isn't a Quarto website |

## Common questions

**How long does it take?** A small website takes under a minute. One with 1,500 files took about seven
minutes the first time, and two minutes to check after that.

**Does it see my password?** No. You sign in on your university's own page, in a Chrome window with
its own profile. Like any browser, that profile may stay signed in, so don't use this on a shared
computer.

**Do I sign in every time?** No, only once Moodle has signed you out, as it does after a while.

**The connection dropped, or I closed the window. What now?** Run it again. It carries on from the
last part that Moodle saved.

**How do I know that it all arrived?** At the end it compares every file in Moodle with yours. It
sends any that differ again, and tells you if that did not help.

**What does it leave out?** Files whose names start with a dot, and folders whose names end in
`.thumbs`, which hold optional pictures of slides.

**Can I use any file name?** Avoid ``& < > " ` | ' : \``, which Moodle takes out of names. If it finds
one, it stops and tells you which file to rename.

**Can I point it at a website that I uploaded to Moodle by hand?** Yes, if it is a "File" item: open the
item's settings in Moodle, and use the address `.../mod/resource/view.php?id=` with the number after
`update=`. It replaces files with the same names, but leaves any others that are already there.

**Who can see the files?** Whoever can open the item. That is everything in the output folder, so
make sure that no solutions are in there.

So far it has been tried on a Mac with Chrome, and on one university's Moodle.

Working on moodle-publish itself? See [DEVELOPING.md](DEVELOPING.md).
