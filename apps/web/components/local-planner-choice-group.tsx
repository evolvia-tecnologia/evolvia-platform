"use client";

import type { ChangeEvent } from "react";

import styles from "./local-planner-shell.module.css";

export type LocalPlannerChoice = {
  value: string;
  label: string;
  description?: string;
};

type LocalPlannerChoiceGroupBase = {
  legend: string;
  hint?: string;
  name: string;
  options: readonly LocalPlannerChoice[];
};

type LocalPlannerChoiceGroupRadioProps = LocalPlannerChoiceGroupBase & {
  mode?: "radio";
  value: string;
  values?: never;
  onChange: (value: string) => void;
};

type LocalPlannerChoiceGroupCheckboxProps = LocalPlannerChoiceGroupBase & {
  mode: "checkbox";
  values: readonly string[];
  value?: never;
  onChange: (values: string[]) => void;
};

export type LocalPlannerChoiceGroupProps =
  | LocalPlannerChoiceGroupRadioProps
  | LocalPlannerChoiceGroupCheckboxProps;

export function LocalPlannerChoiceGroup(props: LocalPlannerChoiceGroupProps) {
  const { legend, hint, name, options } = props;
  const hintId = hint ? `${name}-hint` : undefined;
  const isCheckbox = props.mode === "checkbox";

  function handleRadioChange(event: ChangeEvent<HTMLInputElement>) {
    if (props.mode === "checkbox") {
      return;
    }
    props.onChange(event.currentTarget.value);
  }

  function handleCheckboxChange(event: ChangeEvent<HTMLInputElement>) {
    if (props.mode !== "checkbox") {
      return;
    }

    const nextValue = event.currentTarget.value;
    const checked = event.currentTarget.checked;
    const current = new Set(props.values);

    if (checked) {
      current.add(nextValue);
    } else {
      current.delete(nextValue);
    }

    props.onChange(
      options
        .map((option) => option.value)
        .filter((value) => current.has(value)),
    );
  }

  return (
    <fieldset className={styles.choiceGroup} aria-describedby={hintId}>
      <legend>{legend}</legend>
      {hint ? (
        <p className={styles.choiceHint} id={hintId}>
          {hint}
        </p>
      ) : null}

      <div className={styles.choiceOptions}>
        {options.map((option) => {
          const checked = isCheckbox
            ? props.values.includes(option.value)
            : props.value === option.value;

          return (
            <label className={styles.choiceOption} key={option.value}>
              <input
                checked={checked}
                name={isCheckbox ? `${name}-${option.value}` : name}
                onChange={isCheckbox ? handleCheckboxChange : handleRadioChange}
                type={isCheckbox ? "checkbox" : "radio"}
                value={option.value}
              />
              <span>
                <strong>{option.label}</strong>
                {option.description ? <small>{option.description}</small> : null}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
