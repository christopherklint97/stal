# free-exercise-db

`exercises.json` is the exercise data from
[yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db) at commit
`f00c92c7dcf1216a928a52c3706c7ce8e2f71ed5`, released into the public domain under the
Unlicense (see `LICENSE` in this directory). Thanks to its authors and contributors.

Changes made here: the `images` field was removed and entries are sorted by `id`, one per
line. Everything else is unchanged.

`src/server/exercise-seed.ts` loads it into the database on start; Stål keeps the dataset's
ids so history stays linked if the file is updated.

## Pictures

`public/exercise-images/<id>/0.jpg` and `1.jpg` (start and end position) are the dataset's
pictures from the same commit and under the same Unlicense, unchanged. Only the exercises
Stål prescribes are included (the Health & energy ladders, balance and mobility lists, the
comeback programme's templates and the runner-strength additions): 138 pictures for 69
exercises, about 8 MB. `bun scripts/exercise-images.ts` downloads them again from the pinned
commit and rewrites `src/lib/exercise-images.ts`, the list of exercises that have pictures.
Stål's own `stal-` exercises have no pictures and show their steps as text.
