# free-exercise-db

`exercises.json` is the exercise data from
[yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db) at commit
`f00c92c7dcf1216a928a52c3706c7ce8e2f71ed5`, released into the public domain under the
Unlicense (see `LICENSE` in this directory). Thanks to its authors and contributors.

Changes made here: the `images` field was removed and entries are sorted by `id`, one per
line. Everything else is unchanged.

`scripts/seed-exercises.ts` loads it into the database on start; Stål keeps the dataset's
ids so history stays linked if the file is updated.
