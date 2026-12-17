export const templates = {
  blank: String.raw`\documentclass{article}
\begin{document}
\null
\end{document}
`,
  english: String.raw`\documentclass[11pt]{article}
\usepackage{amsmath,graphicx,booktabs}
\usepackage[hidelinks]{hyperref}
\title{Paper title}
\author{Author}
\date{}
\begin{document}
\maketitle
\begin{abstract}
State the research question and main result.
\end{abstract}
\section{Introduction}
\label{sec:intro}
Introduce the problem here.
\section{Methods}
Describe the method.
\section{Results}
Report the findings.
\section{Conclusion}
Summarize the contribution.
\end{document}
`,
  chinese: String.raw`\documentclass[UTF8]{ctexart}
\usepackage{amsmath,graphicx,booktabs}
\usepackage[hidelinks]{hyperref}
\title{论文标题}
\author{作者}
\date{}
\begin{document}
\maketitle
\begin{abstract}
简述研究问题与主要发现。
\end{abstract}
\section{引言}
\label{sec:intro}
介绍研究背景和问题。
\section{研究方法}
阐述方法与实验设计。
\section{结果与讨论}
分析研究结果。
\section{结论}
总结主要贡献。
\end{document}
`,
};
