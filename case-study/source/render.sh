#!/bin/zsh
# build + rendu LibreOffice -> PNG par slide
SP=/private/tmp/claude-501/s/102615204223/scratchpad; CS=~/projets/talentflow/case-study
set -e
$SP/venv/bin/python -I $CS/source/build_case_study.py $CS/template/template.pptx $CS $SP/csb/out.pptx
rm -f $SP/csb/out.pdf; find $SP/csb -name "s-*.png" -delete
/Applications/LibreOffice.app/Contents/MacOS/soffice -env:UserInstallation=file://$SP/lo-profile --headless --convert-to pdf --outdir $SP/csb $SP/csb/out.pptx >/dev/null 2>&1
$SP/venv/bin/python -I -c "
import fitz; d=fitz.open('$SP/csb/out.pdf'); print('pages', d.page_count)
for i,p in enumerate(d): p.get_pixmap(dpi=150).save('$SP/csb/s-%02d.png'%(i+1))"
