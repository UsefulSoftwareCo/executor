# Website fonts

Geist and Geist Mono for the website, declared in `../../styles/fonts.css`. The
site serves them itself, so a visit makes no request to a font host.

They are the files Google Fonts served for the site's former stylesheet,
`https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;700&display=swap`,
to a current Chromium: one variable font per family and subset, unchanged.
`fonts.css` is that stylesheet with each address pointing at the file here, so
every weight, subset, `unicode-range` and `font-display` is as it was. The build
fingerprints the files into `/_astro/`.

Both families are licensed under the SIL Open Font License 1.1 (`OFL.txt`),
which allows redistributing them with the software, with the copyright notice
and licence kept beside them.
