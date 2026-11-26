using Xunit;

namespace Gonogo.KSP.Tests;

/// <summary>
/// One skipped test for each suite this build dropped for want of KSP's own
/// assemblies, so a run that covers less than CI does says so in its summary:
/// <c>Passed!</c> with <c>Skipped: 0</c> means nothing was dropped.
/// </summary>
public class KspReferenceCoverage
{
#if KSP_MANAGED_ABSENT
    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: every suite this project gates on it was not compiled, so this run covers fewer tests than CI")]
    public void KspManagedSuitesCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: ActiveVessel/DeadActiveVesselTests.cs names the game's own types and was not compiled")]
    public void DeadActiveVesselTestsCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: Localisation/GameNameTests.cs names the game's own types and was not compiled")]
    public void GameNameTestsCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: Localisation/PartActionTextTests.cs names the game's own types and was not compiled")]
    public void PartActionTextTestsCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: CurrencyDelay/DerivedCurrencyWithholdingTests.cs names the game's own types and was not compiled")]
    public void DerivedCurrencyWithholdingTestsCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: CommsLinkLaneScopeTests.cs names the game's own types and was not compiled")]
    public void CommsLinkLaneScopeTestsCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: DevTools/DevCommsOverrideModeTests.cs names the game's own types and was not compiled")]
    public void DevCommsOverrideModeTestsCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: OrbitKnowledgeTests.cs names the game's own types and was not compiled")]
    public void OrbitKnowledgeTestsCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: OrbitTruthFrameTests.cs names the game's own types and was not compiled")]
    public void OrbitTruthFrameTestsCompiled() { }

    [Fact(Skip = "Assembly-CSharp.dll not found under KspManaged: VesselResourceTotalsTests.cs names the game's own types and was not compiled")]
    public void VesselResourceTotalsTestsCompiled() { }
#endif

#if KSP_PHYSICS_ABSENT
    [Fact(Skip = "UnityEngine.PhysicsModule.dll not found under KspManaged: the robotics suites were not compiled, so this run covers fewer tests than CI")]
    public void ServoCaptureSuiteCompiled() { }
#endif

#if KSP_UI_ABSENT && !KSP_MANAGED_ABSENT
    [Fact(Skip = "UnityEngine.UI.dll not found under KspManaged: the comms test of a capture with no craft on screen was not compiled, so this run covers fewer tests than CI")]
    public void NoCraftOnScreenCommsTestCompiled() { }
#endif
}
