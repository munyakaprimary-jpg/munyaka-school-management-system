const learningAreas = useMemo(() => {
    return [
      'Mathematics',
      'English',
      'Kiswahili',
      'Science & Technology',
      'Agriculture & Nutrition',
      'Social Studies',
      'Religious Education',
      'Creative Arts',
      'Religious (CRE)'
    ];
  }, []);

  const defensiveFiltered = useMemo(() => {
    return students.filter((s: any) => {
      const sGrade = normalizeGradeForAnalysis(String(s.grade || s.class || '')).toLowerCase();
      const targetGrade = normalizeGradeForAnalysis(String(grade || '')).toLowerCase();
      if (sGrade && targetGrade && !sGrade.includes(targetGrade) && !targetGrade.includes(sGrade)) {
        return false;
      }
      if (stream && stream !== 'all' && stream !== 'All Streams') {
        const sStream = String(s.stream || '').toLowerCase();
        if (sStream && !sStream.includes(stream.toLowerCase())) return false;
      }
      return true;
    });
  }, [students, grade, stream]);

  const studentResults = useMemo(() => {
    if (!examType) {
      return [];
    }

    const selectedExamObj = dynamicExamTypes.find((t: any) => t.id === examType);
    const selectedExamTitle = String(selectedExamObj?.title || selectedExamObj?.name || examType).trim();
    const selectedExamId = String(selectedExamObj?.id || examType).trim();

    const normYear = String(academicYear || '').trim();
    const normTerm = normalizeTermValue(term || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const targetGradeNorm = normalizeGradeForAnalysis(String(grade || '')).toLowerCase();
    const normExamInput = selectedExamTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
    const normExamId = selectedExamId.toLowerCase();

    const rawResults = defensiveFiltered.map((student: any) => {
      // Strict student grade check
      const sGrade = normalizeGradeForAnalysis(String(student.grade || student.class || '')).toLowerCase();
      if (sGrade && targetGradeNorm && !sGrade.includes(targetGradeNorm) && !targetGradeNorm.includes(sGrade)) {
        return null;
      }
