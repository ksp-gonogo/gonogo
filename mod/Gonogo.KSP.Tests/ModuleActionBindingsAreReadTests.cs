using System;
using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// A group bound to a module's action, such as a scanner's "Stop Scan" bound to
    /// Custom01, reaches the wire with that module's class name; part.Actions alone holds
    /// none of them. Read as source, as <c>CargoBayStatesAreReadPerBayTests</c> is: the read
    /// is of live part modules.
    /// </summary>
    public class ModuleActionBindingsAreReadTests
    {
        private static string Body() => CurrencyDelaySourceText.MethodBody(
            CurrencyDelaySourceText.ReadRelative("KspHost.cs"),
            "private static List<object?> BuildActionBindings(Part part)");

        [Fact]
        public void every_module_s_actions_are_read_with_its_class_name()
        {
            var body = Body();
            Assert.Contains("AddActionBindings(result, part.Actions, null)", body);
            var loop = body.IndexOf("foreach (PartModule module in part.Modules)", StringComparison.Ordinal);
            var read = body.IndexOf("AddActionBindings(result, module.Actions, module.moduleName)", StringComparison.Ordinal);
            Assert.True(loop >= 0 && read > loop, "each module's Actions must be read, named by its moduleName");
        }

        [Fact]
        public void each_module_is_read_inside_its_own_guard()
        {
            var body = Body();
            var loop = body.Substring(body.IndexOf("foreach (PartModule module in part.Modules)", StringComparison.Ordinal));
            var guard = loop.IndexOf("try", StringComparison.Ordinal);
            var read = loop.IndexOf("module.Actions", StringComparison.Ordinal);
            Assert.True(guard >= 0 && guard < read, "a module whose actions throw must not drop the others'");
        }

        [Fact]
        public void a_binding_row_names_its_module()
        {
            var source = CurrencyDelaySourceText.ReadRelative("KspHost.cs");
            var add = CurrencyDelaySourceText.MethodBody(
                source,
                "private static void AddActionBindings(List<object?> result, BaseActionList? actions, string? module)");
            Assert.Contains("SavedPartReads.BindingRow(action.guiName, module, action.actionGroup)", add);
        }
    }
}
