#if SITREP_CODEGEN
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Reinforced.Typings.Fluent;

namespace Sitrep.Contract;

/// <summary>
/// Turns a C# XMLDoc <c>summary</c> body into the lines of a TSDoc block.
///
/// <para>Reinforced.Typings reads the doc file natively, but what it hands the
/// writer is <c>reader.ReadInnerXml()</c>: the summary's raw XML, tags and
/// entities intact. Passed through unchanged, an author hovering the type reads
/// <c>&lt;para&gt;&lt;b&gt;Typing-only mirror.&lt;/b&gt;</c>. This is the
/// translation that stops that, and it is a pure function of its input, so the
/// generated file stays byte-stable across runs.</para>
///
/// <para>Prose is re-wrapped rather than kept at the C# source's line breaks.
/// Those breaks were chosen against a C# indent that no longer applies, and
/// re-wrapping is what makes two runs over the same prose agree regardless of
/// how the C# happened to be formatted.</para>
/// </summary>
public static class RtDocText
{
    /// <summary>
    /// Prose width inside the block, before the leading tabs and <c>* </c>.
    /// </summary>
    private const int Width = 76;

    private static readonly Regex GenericArity = new Regex("`\\d+", RegexOptions.Compiled);
    private static readonly Regex WhitespaceRun = new Regex("\\s+", RegexOptions.Compiled);

    /// <summary>
    /// The element that marks maintainer notes inside a <c>summary</c>. Its
    /// whole subtree is dropped on the way to TSDoc, so it reaches neither the
    /// generated TypeScript nor the AsyncAPI document, and stays in the C#.
    ///
    /// <para>Put what a value is (its vocabulary, its null rule, its shape on
    /// the wire) outside it, and why it is that way inside it. A summary made
    /// of nothing but this element fails generation.</para>
    /// <internal>
    /// An explicit element rather than a heuristic on the prose: a generator
    /// guessing which sentence is which would be wrong quietly, and wrong in the
    /// direction that loses a client fact buried inside an implementation
    /// sentence.
    /// </internal>
    /// </summary>
    public const string InternalElement = "internal";

    /// <summary>
    /// The element a declaration names its reference page with, written beside
    /// its <c>summary</c> as <c>&lt;category&gt;Vessel&lt;/category&gt;</c> and
    /// emitted as the TSDoc <c>@category</c> tag.
    /// </summary>
    public const string CategoryElement = "category";

    /// <summary>
    /// The element that says what a reference page is for, written beside the
    /// <c>category</c> on one declaration of that page and emitted as the TSDoc
    /// <c>@categoryDescription</c> tag, its first line the category's name.
    /// </summary>
    public const string CategoryDescriptionElement = "categoryDescription";

    /// <summary>
    /// The element that retires a declaration, written beside its
    /// <c>summary</c> as what to read instead and when it goes, and emitted as
    /// the TSDoc <c>@deprecated</c> tag.
    /// </summary>
    public const string DeprecatedElement = "deprecated";

    /// <summary>How many <c>deprecated</c> elements have been carried this run.</summary>
    public static int DeprecationsCarried { get; private set; }

    /// <summary>How many <c>category</c> elements have been carried this run.</summary>
    public static int CategoriesCarried { get; private set; }

    /// <summary>How many <c>categoryDescription</c> elements have been carried this run.</summary>
    public static int CategoryDescriptionsCarried { get; private set; }

    /// <summary>
    /// How many <c>internal</c> blocks have been dropped this run.
    /// <internal>
    /// Printed by RtDocVisitor because a stripper that silently stripped
    /// nothing reads exactly like a tree that had nothing to strip, and the two
    /// want opposite fixes.
    /// </internal>
    /// </summary>
    public static int InternalBlocksStripped { get; private set; }

    private sealed class Paragraph
    {
        public string Text = string.Empty;
        public bool Bullet;
    }

    /// <summary>
    /// The doc lines for one summary body, without the <c>/**</c>, the leading
    /// tabs or the <c>*</c> gutter. An empty string is a blank gutter line.
    /// </summary>
    /// <param name="summaryXml">The summary's inner XML, as RT cached it.</param>
    /// <param name="renderCref">
    /// Renders one <c>see cref</c> target. Owned by the caller because whether a
    /// name can be pointed at depends on what the file being written exports,
    /// which this translation cannot know.
    /// </param>
    /// <param name="category">The declaration's <c>category</c>, or null when it names none.</param>
    public static List<string> ToDocLines(
        string summaryXml, Func<string, string> renderCref, out string? category) =>
        ToDocLines(summaryXml, renderCref, out category, out _);

    /// <summary>
    /// The doc lines for one summary body, and the lines of its
    /// <c>categoryDescription</c> in the same form, empty when it has none.
    /// </summary>
    public static List<string> ToDocLines(
        string summaryXml, Func<string, string> renderCref, out string? category,
        out List<string> categoryDescription) =>
        ToDocLines(summaryXml, renderCref, out category, out categoryDescription, out _);

    /// <summary>
    /// The doc lines for one summary body, with its <c>categoryDescription</c>
    /// and its <c>deprecated</c> note in the same form, each empty when it has
    /// none.
    /// </summary>
    public static List<string> ToDocLines(
        string summaryXml, Func<string, string> renderCref, out string? category,
        out List<string> categoryDescription, out List<string> deprecated)
    {
        var paragraphs = Parse(
            summaryXml, renderCref, out var stripped, out category, out var described, out var retired);
        if (stripped > 0 && paragraphs.Count == 0)
        {
            throw new InvalidOperationException(
                "codegen (docs): a summary is entirely <" + InternalElement + ">, so the "
                + "published surface would carry nothing at all for it. The marker separates "
                + "the two audiences; it is not a way to hide a declaration. Say what the "
                + "value IS outside the marker, however briefly. The summary began: "
                + Excerpt(summaryXml));
        }
        if (described.Count > 0 && category == null)
        {
            throw new InvalidOperationException(
                "codegen (docs): a <" + CategoryDescriptionElement + "> describes a page, and this "
                + "declaration names no <" + CategoryElement + "> to say which. The summary began: "
                + Excerpt(summaryXml));
        }
        categoryDescription = Lines(described);
        if (categoryDescription.Count > 0) CategoryDescriptionsCarried++;
        deprecated = Lines(retired);
        if (deprecated.Count > 0) DeprecationsCarried++;
        return Lines(paragraphs);
    }

    /// <summary>
    /// The doc lines for the inner XML of one element, translated as a summary
    /// is and left out of this run's counts.
    /// </summary>
    public static List<string> PlainLines(string innerXml, Func<string, string> renderCref)
    {
        var strippedBefore = InternalBlocksStripped;
        var lines = Lines(Parse(innerXml, renderCref, out _, out _, out _, out _));
        InternalBlocksStripped = strippedBefore;
        return lines;
    }

    private static List<string> Lines(List<Paragraph> paragraphs)
    {
        var lines = new List<string>();
        for (var i = 0; i < paragraphs.Count; i++)
        {
            var p = paragraphs[i];
            // Blank gutter line between paragraphs, but not between consecutive
            // bullets: a list reads as a list only when it is tight.
            if (i > 0 && !(p.Bullet && paragraphs[i - 1].Bullet)) lines.Add(string.Empty);
            if (p.Bullet) Wrap("- " + p.Text, "  ", lines);
            else Wrap(p.Text, string.Empty, lines);
        }
        return lines;
    }

    private static List<Paragraph> Parse(
        string summaryXml, Func<string, string> renderCref, out int stripped, out string? category,
        out List<Paragraph> described, out List<Paragraph> retired)
    {
        stripped = 0;
        category = null;
        var categoryText = new StringBuilder();
        var inCategory = false;
        var summaryParagraphs = new List<Paragraph>();
        var descriptionParagraphs = new List<Paragraph>();
        var describing = false;
        var deprecationParagraphs = new List<Paragraph>();
        var retiring = false;
        var retiredSeen = false;
        // Where a finished paragraph goes: the summary, or the page description
        // or deprecation note while inside that element.
        var paragraphs = summaryParagraphs;
        var sb = new StringBuilder();
        var closers = new Stack<string>();
        var bullet = false;
        // Whether the last thing read was a tag rather than text, which is how
        // a space that WAS in the C# gets put back.
        //
        // RT deserialises the doc file with an XmlSerializer, and that discards
        // whitespace-only text. Whitespace inside a run of prose is mixed
        // content and survives; the line break between `</b>` and `<c>` on the
        // next line is its own node and does not, so `</b>\n<c>` reaches here as
        // `</b><c>` and two words run together. Tags written genuinely adjacent
        // are one occurrence in the whole tree, and that one is on a type the
        // SDK does not export.
        var afterTag = false;

        // Depth inside an `internal` subtree, rather than `XmlReader.Skip()`,
        // because the loop's own read goes through `SafeRead` and `Skip` leaves
        // the reader on the node AFTER the element: the next read would then step
        // over a sibling. Counting is the version that cannot lose a node.
        var skipDepth = 0;
        var strippedHere = 0;

        void Flush(bool nextBullet = false)
        {
            var text = Collapse(sb.ToString());
            if (text.Length > 0) paragraphs.Add(new Paragraph { Text = text, Bullet = bullet });
            sb.Length = 0;
            bullet = nextBullet;
        }

        var settings = new XmlReaderSettings
        {
            ConformanceLevel = ConformanceLevel.Fragment,
            IgnoreWhitespace = false,
            DtdProcessing = DtdProcessing.Prohibit,
        };
        using (var reader = XmlReader.Create(new StringReader(summaryXml), settings))
        {
            while (SafeRead(reader))
            {
                if (skipDepth > 0)
                {
                    if (reader.NodeType == XmlNodeType.Element && !reader.IsEmptyElement) skipDepth++;
                    if (reader.NodeType == XmlNodeType.EndElement) skipDepth--;
                    continue;
                }

                if (inCategory)
                {
                    if (reader.NodeType == XmlNodeType.EndElement
                        && reader.Name.ToLowerInvariant() == CategoryElement)
                    {
                        inCategory = false;
                        continue;
                    }
                    if (reader.NodeType == XmlNodeType.Element)
                    {
                        throw new InvalidOperationException(
                            "codegen (docs): a <" + CategoryElement + "> holds markup; it is a page "
                            + "name and takes plain text. The summary began: " + Excerpt(summaryXml));
                    }
                    categoryText.Append(reader.Value);
                    continue;
                }

                switch (reader.NodeType)
                {
                    case XmlNodeType.Text:
                    case XmlNodeType.CDATA:
                    case XmlNodeType.Whitespace:
                    case XmlNodeType.SignificantWhitespace:
                        sb.Append(reader.Value);
                        afterTag = false;
                        break;

                    case XmlNodeType.Element:
                    {
                        var name = reader.Name.ToLowerInvariant();
                        var empty = reader.IsEmptyElement;

                        // Before the spacing fix-up below, because nothing in
                        // here reaches the buffer: the whole subtree goes.
                        if (name == InternalElement)
                        {
                            Flush();
                            strippedHere++;
                            if (!empty) skipDepth = 1;
                            afterTag = false;
                            break;
                        }

                        if (name == CategoryElement)
                        {
                            if (category != null || categoryText.Length > 0)
                            {
                                throw new InvalidOperationException(
                                    "codegen (docs): a declaration names two <" + CategoryElement
                                    + ">s; it belongs on one reference page. The summary began: "
                                    + Excerpt(summaryXml));
                            }
                            inCategory = !empty;
                            afterTag = false;
                            break;
                        }

                        if (name == CategoryDescriptionElement.ToLowerInvariant())
                        {
                            if (describing || descriptionParagraphs.Count > 0)
                            {
                                throw new InvalidOperationException(
                                    "codegen (docs): a declaration carries two <" + CategoryDescriptionElement
                                    + ">s; its page opens with one. The summary began: " + Excerpt(summaryXml));
                            }
                            Flush();
                            if (!empty)
                            {
                                describing = true;
                                paragraphs = descriptionParagraphs;
                            }
                            afterTag = false;
                            break;
                        }

                        if (name == DeprecatedElement)
                        {
                            if (retiredSeen)
                            {
                                throw new InvalidOperationException(
                                    "codegen (docs): a declaration carries two <" + DeprecatedElement
                                    + ">s; it is retired once. The summary began: " + Excerpt(summaryXml));
                            }
                            retiredSeen = true;
                            Flush();
                            if (!empty)
                            {
                                retiring = true;
                                paragraphs = deprecationParagraphs;
                            }
                            afterTag = false;
                            break;
                        }

                        if (afterTag && sb.Length > 0 && !char.IsWhiteSpace(sb[sb.Length - 1]))
                            sb.Append(' ');
                        afterTag = empty;
                        switch (name)
                        {
                            case "para":
                            case "p":
                            case "list":
                            case "remarks":
                            case "example":
                                Flush();
                                break;
                            case "item":
                                Flush(nextBullet: true);
                                break;
                            case "term":
                            case "description":
                            case "listheader":
                                break;
                            case "b":
                            case "strong":
                                sb.Append("**");
                                if (!empty) closers.Push("**");
                                break;
                            case "i":
                            case "em":
                                sb.Append('*');
                                if (!empty) closers.Push("*");
                                break;
                            case "c":
                            case "code":
                                sb.Append('`');
                                if (!empty) closers.Push("`");
                                break;
                            case "see":
                            case "seealso":
                            {
                                var cref = reader.GetAttribute("cref");
                                var langword = reader.GetAttribute("langword");
                                var href = reader.GetAttribute("href");
                                // A `see` with a body says what to call it; only
                                // the self-closing form has to be named for the
                                // reader, and every one in this tree is that form.
                                if (!empty) { closers.Push(string.Empty); break; }
                                if (!string.IsNullOrEmpty(cref)) { sb.Append(renderCref(cref)); break; }
                                if (!string.IsNullOrEmpty(langword)) { sb.Append('`').Append(langword).Append('`'); break; }
                                if (!string.IsNullOrEmpty(href)) sb.Append(href);
                                break;
                            }
                            case "paramref":
                            case "typeparamref":
                            {
                                var n = reader.GetAttribute("name");
                                if (!empty && n == null) { closers.Push(string.Empty); break; }
                                if (n != null) sb.Append('`').Append(n).Append('`');
                                if (!empty) closers.Push(string.Empty);
                                break;
                            }
                            case "br":
                                sb.Append(' ');
                                break;
                            default:
                                if (!empty) closers.Push(string.Empty);
                                break;
                        }
                        break;
                    }

                    case XmlNodeType.EndElement:
                    {
                        if (retiring && reader.Name.ToLowerInvariant() == DeprecatedElement)
                        {
                            Flush();
                            retiring = false;
                            paragraphs = summaryParagraphs;
                            afterTag = false;
                            break;
                        }
                        if (describing && reader.Name.ToLowerInvariant() == CategoryDescriptionElement.ToLowerInvariant())
                        {
                            Flush();
                            describing = false;
                            paragraphs = summaryParagraphs;
                            afterTag = false;
                            break;
                        }
                        switch (reader.Name.ToLowerInvariant())
                        {
                            case "para":
                            case "p":
                            case "list":
                            case "item":
                            case "remarks":
                            case "example":
                                Flush();
                                break;
                            case "term":
                            case "description":
                            case "listheader":
                                break;
                            default:
                                if (closers.Count > 0) sb.Append(closers.Pop());
                                break;
                        }
                        afterTag = true;
                        break;
                    }
                }
            }
        }

        Flush();
        if (retiredSeen && deprecationParagraphs.Count == 0)
        {
            throw new InvalidOperationException(
                "codegen (docs): an empty <" + DeprecatedElement + "> says nothing about what to read "
                + "instead. The summary began: " + Excerpt(summaryXml));
        }
        retired = deprecationParagraphs;
        described = descriptionParagraphs;
        stripped = strippedHere;
        InternalBlocksStripped += strippedHere;
        var named = Collapse(categoryText.ToString());
        if (named.Length > 0)
        {
            category = named;
            CategoriesCarried++;
        }
        return summaryParagraphs;
    }

    /// <summary>
    /// The first few words of a summary, flattened, for an error that has no
    /// declaration name to hand: <c>RtJsdocNode</c> carries the prose and
    /// not whose prose it is, and the opening words identify a block faster than
    /// a type name would anyway.
    /// </summary>
    private static string Excerpt(string summaryXml)
    {
        var text = Collapse(Regex.Replace(summaryXml ?? string.Empty, "<[^>]*>", " "));
        return text.Length <= 90 ? text : text.Substring(0, 90) + "...";
    }

    /// <summary>
    /// A malformed summary is prose we cannot read, not a build failure: the
    /// reader stops and the paragraphs collected so far are kept. Codegen
    /// refusing to run over a stray angle bracket in a comment would be the
    /// worse trade.
    /// </summary>
    private static bool SafeRead(XmlReader reader)
    {
        try { return reader.Read(); }
        catch (XmlException) { return false; }
    }

    private static string Collapse(string s) => WhitespaceRun.Replace(s, " ").Trim();

    private static void Wrap(string text, string hang, List<string> into)
    {
        var line = new StringBuilder();
        var empty = true;
        foreach (var word in text.Split(' '))
        {
            if (word.Length == 0) continue;
            if (!empty && line.Length + 1 + word.Length > Width)
            {
                into.Add(line.ToString());
                line.Length = 0;
                line.Append(hang);
                empty = true;
            }
            if (!empty) line.Append(' ');
            line.Append(word);
            empty = false;
        }
        if (!empty) into.Add(line.ToString());
    }

    /// <summary>
    /// The simple name a <c>cref</c> value points at, with the doc-id kind
    /// prefix, the parameter list and the generic arity marker removed.
    /// </summary>
    public static string[] CrefSegments(string cref)
    {
        if (string.IsNullOrEmpty(cref)) return new string[0];
        var body = cref;
        if (body.Length > 1 && body[1] == ':') body = body.Substring(2);
        var paren = body.IndexOf('(');
        if (paren >= 0) body = body.Substring(0, paren);
        body = GenericArity.Replace(body, string.Empty);
        return body.Split('.');
    }

    /// <summary>
    /// Whether a <c>cref</c> is one the C# compiler could not resolve. Those
    /// arrive as <c>!:Whatever</c> and name a symbol that no longer exists, so
    /// nothing is pointed at.
    /// </summary>
    public static bool IsUnresolvedCref(string cref) =>
        !string.IsNullOrEmpty(cref) && cref.Length > 1 && cref[0] == '!';

    /// <summary>
    /// Folds each member's <c>remarks</c> into its <c>summary</c> as a trailing
    /// paragraph, and moves its <c>category</c>, <c>categoryDescription</c> and
    /// <c>deprecated</c> inside the summary, in a sibling copy of the doc file, and registers that
    /// copy so RT reads it.
    ///
    /// <para>RT parses <c>remarks</c> and then never emits it, and does not read
    /// <c>category</c>, <c>categoryDescription</c> or <c>deprecated</c> at all: only
    /// <c>Summary.Text</c> reaches a generated declaration.</para>
    ///
    /// <para>Registered through <c>AdditionalDocumentationPathes</c> rather than
    /// written over the compiler's own output: additional files are cached after
    /// the main one and win on a key collision, so the merged copy overrides
    /// exactly the members it carries and the build's own artifact is left
    /// alone. It has to happen here because the fluent configuration is applied
    /// before the documentation is loaded, which is the only window in which
    /// adding a path still has an effect.</para>
    /// </summary>
    public static void MergeIntoSummaries(ConfigurationBuilder builder)
    {
        var source = builder.Context.DocumentationFilePath;
        if (string.IsNullOrEmpty(source) || !File.Exists(source)) return;

        XDocument doc;
        try { doc = XDocument.Load(source); }
        catch (XmlException) { return; }

        var members = new List<XElement>();
        foreach (var member in doc.Descendants("member"))
        {
            var remarks = member.Element("remarks");
            var category = member.Element(CategoryElement);
            var categoryDescription = member.Element(CategoryDescriptionElement);
            var deprecated = member.Elements(DeprecatedElement).ToList();
            if (remarks == null && category == null && categoryDescription == null && deprecated.Count == 0) continue;
            var summary = member.Element("summary");
            if (summary == null)
            {
                summary = new XElement("summary");
                member.AddFirst(summary);
            }
            if (remarks != null)
            {
                var carried = new XElement("para");
                foreach (var node in remarks.Nodes()) carried.Add(node);
                summary.Add(carried);
                remarks.Remove();
            }
            if (category != null)
            {
                category.Remove();
                summary.Add(category);
            }
            if (categoryDescription != null)
            {
                categoryDescription.Remove();
                summary.Add(categoryDescription);
            }
            foreach (var note in deprecated)
            {
                note.Remove();
                summary.Add(note);
            }
            members.Add(member);
        }
        if (members.Count == 0) return;

        var merged = new XDocument(new XElement("doc", new XElement("members", members)));
        var target = Path.ChangeExtension(source, ".remarks.xml");
        merged.Save(target);
        builder.Context.Project.AdditionalDocumentationPathes.Add(target);
    }
}
#endif
